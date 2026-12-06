import { createHash } from 'node:crypto'
import { Injectable } from '@nestjs/common'
import { AccessScopeService } from '../../common/auth/accessScope.service.js'
import { Clock } from '../../common/clock/clock.js'
import { AppException } from '../../common/errors/appException.js'
import { Configuration } from '../../config/configuration.js'
import { DatabaseService } from '../../database/database.service.js'
import {
	AttemptStatus,
	Gateway,
	IdempotencyStatus,
	InvoiceStatus,
	type Invoice,
	type Payment,
	PaymentStatus,
	type PaymentAttempt,
	Prisma,
} from '../../generated/prisma/client.js'
import type { AuthContext } from '../../types/auth.js'
import type { AuditEntry } from '../../types/audit.js'
import type { CheckoutSession } from '../../types/gateway.js'
import type { CheckoutData, CreateStep } from '../../types/payment.js'
import { AuditLogService } from '../auditLog/auditLog.service.js'
import { ReconcileService } from './reconcile.service.js'
import { GatewayHealthService } from '../gateways/gatewayHealth.service.js'
import { RoutingService } from '../gateways/routing.service.js'
import { callProvider } from '../gateways/callProvider.js'
import { GatewayFailure } from '../gateways/gatewayFailure.js'
import { GatewayRegistry } from '../gateways/gatewayRegistry.js'
import { outstandingMinor } from '../invoices/invoice.mapper.js'
import type { CreatePaymentDto, PaymentDto, PaymentStatusDto } from './dto/createPayment.dto.js'
import { toPaymentDto, toPaymentStatusDto } from './payment.mapper.js'

const SCOPE = 'payments.create'
const KEY_TTL_MS = 24 * 60 * 60 * 1000
// Stripe wants at least 30 minutes counted on its own clock, so exactly 30 would sometimes be refused.
const CHECKOUT_LIFETIME_MS = 31 * 60 * 1000

const UNIQUE_VIOLATION = 'P2002'

/**
 * Starts a payment for an invoice (spec 0006 child 0002). Three steps, so no network call ever sits inside a
 * database transaction (AC-7): (1) one transaction decides and writes the payment, the attempt and the
 * idempotency record; (2) the provider is called with a hard time limit; (3) a second transaction saves what
 * the provider answered. The browser never supplies an amount, currency or gateway.
 */
@Injectable()
export class PaymentService {
	constructor(
		private readonly db: DatabaseService,
		private readonly audit: AuditLogService,
		private readonly clock: Clock,
		private readonly config: Configuration,
		private readonly gateways: GatewayRegistry,
		private readonly scope: AccessScopeService,
		private readonly routing: RoutingService,
		private readonly health: GatewayHealthService,
		private readonly reconcile: ReconcileService,
	) {}

	/**
	 * One payment the caller may see, with its invoice and newest attempt (spec 0006 child 0003 AC-10, child 0004).
	 * A payment outside the caller's scope answers exactly like a missing one. Never cached: a payment status is read fresh.
	 */
	async get(auth: AuthContext, id: string): Promise<PaymentStatusDto> {
		const payment = await this.db.payment.findFirst({
			where: { id, ...(await this.scope.paymentWhere(auth)) },
			include: {
				invoice: true,
				attempts: { orderBy: { attemptNumber: 'desc' }, take: 1 },
			},
		})

		if (!payment) throw new AppException('NOT_FOUND', 'Payment not found.')

		return toPaymentStatusDto(payment, payment.invoice, payment.attempts[0] ?? null)
	}

	async create(auth: AuthContext, key: string, body: CreatePaymentDto): Promise<PaymentDto> {
		const customerId = await this.customerIdOf(auth)

		if (!customerId) throw new AppException('NOT_FOUND', 'Invoice not found.')

		const requestHash = this.hashOf(body)
		const entries: AuditEntry[] = []

		await this.settleStaleAttempt(auth, customerId, body.invoiceId)

		const step = await this.decide(
			auth,
			customerId,
			key,
			requestHash,
			body.invoiceId,
			entries,
		).catch((error: unknown) => {
			// Two calls with the same key at the same moment: the loser meets the unique key.
			if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === UNIQUE_VIOLATION)
				throw new AppException(
					'IDEMPOTENCY_KEY_IN_FLIGHT',
					'A request with this Idempotency-Key is still being processed.',
				)

			throw error
		})

		this.audit.announce(entries)

		if (step.kind === 'respond') return this.answer(step.payment, step.attempt)

		return this.callProviderFor(step.payment, step.attempt, step.invoice)
	}

	/**
	 * A retry never starts on top of an attempt the provider may have settled (spec 0008 D-AC-2). If the live payment's
	 * newest attempt is still `pending` but its checkout page has expired, the provider is asked first, outside any
	 * transaction. Paid: the payment is marked paid and this request answers `409 INVOICE_NOT_PAYABLE`. Expired or
	 * failed: the attempt is closed and the normal flow adds a new one. Still open or unreachable: nothing changes
	 * (an unreachable provider answers 503, so a customer is never charged twice by a guess).
	 */
	private async settleStaleAttempt(
		auth: AuthContext,
		customerId: string,
		invoiceId: string,
	): Promise<void> {
		const live = await this.db.payment.findFirst({
			where: { invoiceId, customerId, status: PaymentStatus.PENDING },
			include: { attempts: { orderBy: { attemptNumber: 'desc' }, take: 1 } },
		})
		const attempt = live?.attempts[0]

		if (!attempt || attempt.status !== AttemptStatus.PENDING || !attempt.providerReference) return

		const checkout = attempt.checkoutData as Partial<CheckoutData> | null
		const expiresAt = checkout?.expiresAt ? new Date(checkout.expiresAt).getTime() : null

		if (expiresAt === null || expiresAt > this.clock.now().getTime()) return

		const outcome = await this.reconcile
			.reconcileAttempt(attempt.id, `user:${auth.userId}`)
			.catch((error: unknown) => {
				if (error instanceof GatewayFailure)
					throw new AppException(
						'SERVICE_UNAVAILABLE',
						'The payment provider cannot be reached right now.',
					)

				throw error
			})

		if (outcome.result === 'paid')
			throw new AppException('INVOICE_NOT_PAYABLE', 'This invoice has just been paid.')
	}

	// Step 1. Locks in the fixed order (invoice, then payment, then attempt), no network call inside.
	private decide(
		auth: AuthContext,
		customerId: string,
		key: string,
		requestHash: string,
		invoiceId: string,
		entries: AuditEntry[],
	): Promise<CreateStep> {
		return this.db.$transaction(async tx => {
			entries.length = 0

			const invoice = await this.lockInvoice(tx, invoiceId, customerId)

			if (!invoice) throw new AppException('NOT_FOUND', 'Invoice not found.')

			const now = this.clock.now()
			const known = await tx.idempotencyKey.findUnique({
				where: { userId_scope_key: { userId: auth.userId, scope: SCOPE, key } },
			})

			if (known && known.expiresAt.getTime() > now.getTime()) {
				if (known.requestHash !== requestHash)
					throw new AppException(
						'IDEMPOTENCY_KEY_REUSED',
						'This Idempotency-Key was already used with a different request.',
					)

				return this.replay(tx, known.resourceId, invoice, now)
			}

			if (known) await tx.idempotencyKey.delete({ where: { id: known.id } })

			const live = await tx.payment.findFirst({
				where: { invoiceId, status: { in: [PaymentStatus.PENDING, PaymentStatus.FAILED] } },
			})
			let step: CreateStep

			if (!live) {
				step = await this.startPayment(tx, invoice, now, entries)
			} else {
				await this.lockPayment(tx, live.id)
				step = await this.reuse(tx, live, invoice, now, entries)
			}

			await tx.idempotencyKey.create({
				data: {
					userId: auth.userId,
					scope: SCOPE,
					key,
					requestHash,
					status: IdempotencyStatus.COMPLETED,
					resourceType: 'payment',
					resourceId: step.payment.id,
					expiresAt: new Date(now.getTime() + KEY_TTL_MS),
				},
			})

			return step
		})
	}

	// A new payment and its first attempt, from the invoice as it is under the lock (AC-1, AC-2).
	private async startPayment(
		tx: Prisma.TransactionClient,
		invoice: Invoice,
		now: Date,
		entries: AuditEntry[],
	): Promise<CreateStep> {
		const owed = this.payableAmount(invoice)

		const payment = await tx.payment.create({
			data: {
				customerId: invoice.customerId,
				invoiceId: invoice.id,
				branchId: invoice.branchId,
				amountMinor: owed,
				currency: invoice.currency,
				status: PaymentStatus.PENDING,
			},
		})
		const attempt = await this.addAttempt(tx, payment, 1, now)

		entries.push(this.paymentEntry(payment), this.attemptEntry(attempt))
		await this.audit.recordInTransaction(tx, entries)

		return { kind: 'call', payment, attempt, invoice }
	}

	// A live payment already exists for this invoice (AC-4).
	private async reuse(
		tx: Prisma.TransactionClient,
		live: Payment,
		invoice: Invoice,
		now: Date,
		entries: AuditEntry[],
	): Promise<CreateStep> {
		const latest = await this.latestAttempt(tx, live.id)

		if (live.status === PaymentStatus.FAILED) {
			// The customer's checkout failed or expired: a new attempt on the same payment.
			this.payableAmount(invoice)

			const attempt = await this.addAttempt(tx, live, (latest?.attemptNumber ?? 0) + 1, now)
			const payment = await tx.payment.update({
				where: { id: live.id },
				data: { status: PaymentStatus.PENDING },
			})

			entries.push(
				{
					action: 'UPDATE',
					entity: 'payment',
					entityId: payment.id,
					oldData: { status: 'failed' },
					newData: { status: 'pending' },
				},
				this.attemptEntry(attempt),
			)
			await this.audit.recordInTransaction(tx, entries)

			return { kind: 'call', payment, attempt, invoice }
		}

		if (!latest) throw new AppException('CONFLICT', 'The payment has no attempt.')

		return this.stateOf(live, latest, invoice, now)
	}

	// Same key again: answer from what is stored (AC-3).
	private async replay(
		tx: Prisma.TransactionClient,
		paymentId: string | null,
		invoice: Invoice,
		now: Date,
	): Promise<CreateStep> {
		const payment = paymentId ? await tx.payment.findUnique({ where: { id: paymentId } }) : null
		const latest = payment ? await this.latestAttempt(tx, payment.id) : null

		if (!payment || !latest) throw new AppException('CONFLICT', 'The earlier payment is gone.')

		if (latest.status === AttemptStatus.FAILED) throw this.failureOf(latest)

		return this.stateOf(payment, latest, invoice, now)
	}

	// What a stored payment and its latest attempt mean for a caller now.
	private stateOf(
		payment: Payment,
		attempt: PaymentAttempt,
		invoice: Invoice,
		now: Date,
	): CreateStep {
		if (attempt.status !== AttemptStatus.CREATED) return { kind: 'respond', payment, attempt }

		const age = now.getTime() - attempt.createdAt.getTime()

		// Still waiting on the provider: tell the caller to retry shortly.
		if (age < this.config.gatewayTimeoutMs)
			throw new AppException(
				'IDEMPOTENCY_KEY_IN_FLIGHT',
				'The payment is still being set up. Try again in a moment.',
			)

		// A crash between the provider answer and the save: ask again with the same provider key (AC-4).
		return { kind: 'call', payment, attempt, invoice }
	}

	// Step 2 and 3: the provider call, then save the outcome.
	private async callProviderFor(
		payment: Payment,
		attempt: PaymentAttempt,
		invoice: Invoice,
	): Promise<PaymentDto> {
		const adapter = this.gateways.get(attempt.gateway)

		try {
			const session = await callProvider(this.config.gatewayTimeoutMs, signal =>
				adapter.createCheckout(
					{
						attemptId: attempt.id,
						paymentId: payment.id,
						invoiceId: invoice.id,
						invoiceNumber: invoice.number,
						amountMinor: payment.amountMinor,
						currency: payment.currency,
						// From the attempt's own creation time, so a repeat call sends the same value
						// and the provider's idempotency check sees an identical request.
						expiresAtSeconds: Math.floor(
							(attempt.createdAt.getTime() + CHECKOUT_LIFETIME_MS) / 1000,
						),
						successUrl: `${this.config.appBaseUrl}/payments/${payment.id}`,
						cancelUrl: `${this.config.appBaseUrl}/invoices/${invoice.id}?payment=cancelled`,
					},
					signal,
				),
			)

			const saved = await this.saveSession(attempt, session)

			await this.recordHealth(attempt.gateway, true)

			return toPaymentDto(payment, saved, this.clock.now())
		} catch (error) {
			if (error instanceof GatewayFailure) {
				await this.recordHealth(attempt.gateway, false, error.code)
				await this.saveFailure(payment, attempt, invoice, error)

				throw this.exceptionFor(error.code)
			}

			throw error
		}
	}

	// Health is recorded after the provider call and outside any transaction. It can never fail a payment.
	private async recordHealth(
		gateway: Gateway,
		ok: boolean,
		code = 'provider_error',
	): Promise<void> {
		const now = this.clock.now()

		await (ok
			? this.health.recordSuccess(gateway, now)
			: this.health.recordFailure(gateway, code, now)
		).catch(() => undefined)
	}

	// One statement, no locks: the attempt moves from created to pending with the provider's answer.
	private async saveSession(
		attempt: PaymentAttempt,
		session: CheckoutSession,
	): Promise<PaymentAttempt> {
		const startedAt = this.clock.now()
		const entries: AuditEntry[] = []
		// One statement for the attempt plus its audit row, in a small transaction of its own (spec 0007 child 0001 AC-5).
		const updated = await this.db.$transaction(async tx => {
			entries.length = 0

			const rows = await tx.paymentAttempt.updateManyAndReturn({
				where: { id: attempt.id, status: AttemptStatus.CREATED },
				data: {
					status: AttemptStatus.PENDING,
					providerReference: session.providerReference,
					checkoutData: { url: session.checkoutUrl, expiresAt: session.expiresAt },
					startedAt,
				},
			})

			if (rows.length > 0) {
				entries.push({
					action: 'UPDATE',
					entity: 'payment_attempt',
					entityId: attempt.id,
					oldData: { status: 'created' },
					newData: { status: 'pending' },
				})
				await this.audit.recordInTransaction(tx, entries)
			}

			return rows
		})

		this.audit.announce(entries)

		// Something else already moved the attempt (a webhook, or a repeat of this call): use what is stored.
		return (
			updated[0] ?? (await this.db.paymentAttempt.findUniqueOrThrow({ where: { id: attempt.id } }))
		)
	}

	// The attempt and the payment both become failed, so nothing is left in flight (AC-7).
	private async saveFailure(
		payment: Payment,
		attempt: PaymentAttempt,
		invoice: Invoice,
		failure: GatewayFailure,
	): Promise<void> {
		const entries: AuditEntry[] = []

		await this.db.$transaction(async tx => {
			entries.length = 0

			await this.lockInvoice(tx, invoice.id, invoice.customerId)
			await this.lockPayment(tx, payment.id)

			const failed = await tx.paymentAttempt.updateManyAndReturn({
				where: { id: attempt.id, status: AttemptStatus.CREATED },
				data: {
					status: AttemptStatus.FAILED,
					failureCode: failure.code,
					failureMessage: failure.safeMessage,
					completedAt: this.clock.now(),
				},
			})

			// A late webhook or another call already settled this attempt: leave it alone.
			if (failed.length === 0) return

			const paymentFailed = await tx.payment.updateMany({
				where: { id: payment.id, status: PaymentStatus.PENDING },
				data: { status: PaymentStatus.FAILED },
			})

			entries.push({
				action: 'UPDATE',
				entity: 'payment_attempt',
				entityId: attempt.id,
				oldData: { status: 'created' },
				newData: { status: 'failed', failureCode: failure.code },
			})

			// The payment row too, so no status change goes unrecorded (spec 0007 child 0001 AC-5).
			if (paymentFailed.count > 0)
				entries.push({
					action: 'UPDATE',
					entity: 'payment',
					entityId: payment.id,
					oldData: { status: 'pending' },
					newData: { status: 'failed' },
				})

			await this.audit.recordInTransaction(tx, entries)
		})

		this.audit.announce(entries)
	}

	private answer(payment: Payment, attempt: PaymentAttempt): PaymentDto {
		return toPaymentDto(payment, attempt, this.clock.now())
	}

	private failureOf(attempt: PaymentAttempt): AppException {
		return this.exceptionFor(attempt.failureCode === 'timeout' ? 'timeout' : 'provider_error')
	}

	private exceptionFor(code: 'timeout' | 'provider_error'): AppException {
		return code === 'timeout'
			? new AppException('GATEWAY_TIMEOUT', 'The payment provider did not answer in time.')
			: new AppException('GATEWAY_ERROR', 'The payment provider could not start the payment.')
	}

	// The amount to pay is always worked out here from the locked invoice, never taken from the request.
	private payableAmount(invoice: Invoice): bigint {
		const owed = outstandingMinor(invoice)

		if (invoice.status !== InvoiceStatus.OPEN || owed <= 0n)
			throw new AppException('INVOICE_NOT_PAYABLE', 'This invoice has nothing to pay.')

		return owed
	}

	// The gateway for a new attempt is picked here by `RoutingService`, from the live settings read in this transaction.
	private async addAttempt(
		tx: Prisma.TransactionClient,
		payment: Payment,
		attemptNumber: number,
		now: Date,
	): Promise<PaymentAttempt> {
		const choice = await this.routing.pick(tx, payment.currency)

		return tx.paymentAttempt.create({
			data: {
				paymentId: payment.id,
				attemptNumber,
				gateway: choice.gateway,
				status: AttemptStatus.CREATED,
				amountMinor: payment.amountMinor,
				currency: payment.currency,
				routingSnapshot: {
					gateway: choice.gateway.toLowerCase(),
					reason: choice.reason,
					weights: choice.weights,
					roll: choice.roll,
				},
				createdAt: now,
			},
		})
	}

	private latestAttempt(tx: Prisma.TransactionClient, paymentId: string) {
		return tx.paymentAttempt.findFirst({ where: { paymentId }, orderBy: { attemptNumber: 'desc' } })
	}

	private async lockInvoice(
		tx: Prisma.TransactionClient,
		invoiceId: string,
		customerId: string,
	): Promise<Invoice | null> {
		const locked = await tx.$queryRaw`
			SELECT id FROM invoices WHERE id = ${invoiceId}::uuid AND customer_id = ${customerId}::uuid
			FOR NO KEY UPDATE`

		return Array.isArray(locked) && locked.length === 0
			? null
			: tx.invoice.findUnique({ where: { id: invoiceId } })
	}

	private async lockPayment(tx: Prisma.TransactionClient, paymentId: string): Promise<void> {
		await tx.$queryRaw`SELECT id FROM payments WHERE id = ${paymentId}::uuid FOR NO KEY UPDATE`
	}

	private paymentEntry(payment: Payment): AuditEntry {
		return {
			action: 'CREATE',
			entity: 'payment',
			entityId: payment.id,
			newData: {
				invoiceId: payment.invoiceId,
				amountMinor: payment.amountMinor.toString(),
				currency: payment.currency,
				status: 'pending',
			},
		}
	}

	private attemptEntry(attempt: PaymentAttempt): AuditEntry {
		return {
			action: 'CREATE',
			entity: 'payment_attempt',
			entityId: attempt.id,
			newData: {
				paymentId: attempt.paymentId,
				attemptNumber: attempt.attemptNumber,
				gateway: attempt.gateway.toLowerCase(),
				amountMinor: attempt.amountMinor.toString(),
				status: 'created',
			},
		}
	}

	// Same invoice, same hash, whatever the key spelling of the id.
	private hashOf(body: CreatePaymentDto): string {
		return createHash('sha256')
			.update(JSON.stringify({ invoiceId: body.invoiceId.toLowerCase() }))
			.digest('hex')
	}

	private async customerIdOf(auth: AuthContext): Promise<string | null> {
		const customer = await this.db.customer.findUnique({
			where: { userId: auth.userId },
			select: { id: true },
		})

		return customer?.id ?? null
	}
}
