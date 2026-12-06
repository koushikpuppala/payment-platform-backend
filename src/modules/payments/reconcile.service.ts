import { Injectable } from '@nestjs/common'
import { AccessScopeService } from '../../common/auth/accessScope.service.js'
import { Clock } from '../../common/clock/clock.js'
import { AppException } from '../../common/errors/appException.js'
import { Configuration } from '../../config/configuration.js'
import { DatabaseService } from '../../database/database.service.js'
import { AttemptStatus } from '../../generated/prisma/client.js'
import type { AuthContext } from '../../types/auth.js'
import type { GatewayEvent, GatewayEventKind, ProviderStatus } from '../../types/gateway.js'
import type { ReconcileOutcome } from '../../types/payment.js'
import { callProvider } from '../gateways/callProvider.js'
import { GatewayFailure } from '../gateways/gatewayFailure.js'
import { GatewayHealthService } from '../gateways/gatewayHealth.service.js'
import { GatewayRegistry } from '../gateways/gatewayRegistry.js'
import { PaymentProcessingService } from './paymentProcessing.service.js'

const KIND: Record<ProviderStatus['kind'], GatewayEventKind> = {
	paid: 'payment_succeeded',
	expired: 'payment_expired',
	failed: 'payment_failed',
	pending: 'ignored',
}

/**
 * Settles an uncertain attempt from the provider's own answer (spec 0008 part E). The provider is asked outside any
 * transaction. Its answer becomes the same event a webhook would have carried and goes through the shared
 * processing, with the dedupe key `reconcile:<attempt>:<kind>`, so repeating a reconcile changes nothing, a late real
 * webhook for the same fact is a normal repeat, and the amount and currency are checked exactly as for a webhook.
 */
@Injectable()
export class ReconcileService {
	constructor(
		private readonly db: DatabaseService,
		private readonly clock: Clock,
		private readonly config: Configuration,
		private readonly gateways: GatewayRegistry,
		private readonly health: GatewayHealthService,
		private readonly processing: PaymentProcessingService,
		private readonly scope: AccessScopeService,
	) {}

	/** Reconciles the newest attempt still in flight of a payment the caller may see. */
	async reconcilePayment(auth: AuthContext, paymentId: string): Promise<ReconcileOutcome> {
		const payment = await this.db.payment.findFirst({
			where: { id: paymentId, ...(await this.scope.paymentWhere(auth)) },
			include: { attempts: { orderBy: { attemptNumber: 'desc' }, take: 1 } },
		})

		if (!payment) throw new AppException('NOT_FOUND', 'Payment not found.')

		const attempt = payment.attempts[0]

		if (!attempt) throw new AppException('NOT_FOUND', 'Payment not found.')

		try {
			return await this.reconcileAttempt(attempt.id, `user:${auth.userId}`)
		} catch (error) {
			if (error instanceof GatewayFailure)
				throw new AppException(
					'SERVICE_UNAVAILABLE',
					'The payment provider cannot be reached right now.',
				)

			throw error
		}
	}

	/** Throws a `GatewayFailure` when the provider cannot answer, so the outbox retries it. */
	async reconcileAttempt(attemptId: string, actor: string): Promise<ReconcileOutcome> {
		const attempt = await this.db.paymentAttempt.findUniqueOrThrow({ where: { id: attemptId } })
		const base = { paymentId: attempt.paymentId, attemptId }

		if (attempt.status !== AttemptStatus.PENDING && attempt.status !== AttemptStatus.CREATED)
			return { ...base, result: 'nothing_to_do' }

		// A created attempt that never reached the provider has nothing to look up: the next payment request finishes it.
		if (!attempt.providerReference) return { ...base, result: 'no_reference' }

		const adapter = this.gateways.get(attempt.gateway)
		const reference = attempt.providerReference
		// A failed lookup is not counted toward a gateway going down: one stuck attempt retried again and again would
		// otherwise switch a healthy gateway off for good. Only creating payments counts (spec 0008 B-AC-3), and an answer here lifts a gateway that is `down`.
		const status: ProviderStatus = await callProvider(this.config.gatewayTimeoutMs, signal =>
			adapter.fetchStatus({ attemptId, providerReference: reference }, signal),
		)

		await this.health.recordRecovery(attempt.gateway, this.clock.now()).catch(() => undefined)

		if (status.kind === 'pending') return { ...base, result: 'pending' }

		const event: GatewayEvent = {
			id: `reconcile:${attemptId}:${status.kind}`,
			type: `reconcile.${status.kind}`,
			createdAt: this.clock.now(),
			kind: KIND[status.kind],
			attemptId,
			providerReference: reference,
			amountMinor: status.amountMinor,
			currency: status.currency,
			payload: { source: 'reconcile', kind: status.kind },
		}

		await this.processing.process(attempt.gateway, event, actor)

		return { ...base, result: status.kind }
	}
}
