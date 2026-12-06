import { createHash } from 'node:crypto'
import { Injectable } from '@nestjs/common'
import { AccessScopeService } from '../../common/auth/accessScope.service.js'
import { Clock } from '../../common/clock/clock.js'
import { AppException } from '../../common/errors/appException.js'
import { PaginationService } from '../../common/service/pagination.service.js'
import { toMoney } from '../../common/utils/money.js'
import { toOrderBy } from '../../common/utils/sort.js'
import { Configuration } from '../../config/configuration.js'
import { DatabaseService } from '../../database/database.service.js'
import {
	AttemptStatus,
	IdempotencyStatus,
	type Prisma,
	type Refund,
	RefundReason,
	RefundStatus,
} from '../../generated/prisma/client.js'
import type { Paginated } from '../../types/api.js'
import type { AuditEntry } from '../../types/audit.js'
import type { AuthContext } from '../../types/auth.js'
import type { CodedError, GatewayEvent } from '../../types/gateway.js'
import { AuditLogService } from '../auditLog/auditLog.service.js'
import { callProvider } from '../gateways/callProvider.js'
import { GatewayHealthService } from '../gateways/gatewayHealth.service.js'
import { GatewayRegistry } from '../gateways/gatewayRegistry.js'
import { OutboxService } from '../outbox/outbox.service.js'
import { PaymentProcessingService } from '../payments/paymentProcessing.service.js'
import type { CreateRefundDto, QueryRefundDto, RefundDto } from './dto/refund.dto.js'

export const REFUND_JOB = 'refund.create'
const SCOPE = 'refunds.create'
const KEY_TTL_MS = 24 * 60 * 60 * 1000
const UNIQUE_VIOLATION = 'P2002'

const toDto = (row: Refund): RefundDto => ({
	id: row.id,
	paymentId: row.paymentId,
	attemptId: row.attemptId,
	amount: toMoney(row.amountMinor, row.currency),
	status: row.status,
	reason: row.reason,
	failureCode: row.failureCode,
	createdAt: row.createdAt.toISOString(),
	completedAt: row.completedAt?.toISOString() ?? null,
})

/**
 * Refunds (spec 0008 part F). Creating one reserves the money at once, under the lock order invoice, payment,
 * allocation, attempt: the refund is `pending`, the allocation `reversed`, the payment and attempt `refunded` and the
 * payment `excess` counters move together, so two parallel refunds can never exceed the cap. A job on the outbox
 * then asks the provider (never inside a transaction). A refund becomes `succeeded` or `failed` only through the shared
 * processing, from a verified provider event or the provider's immediate answer.
 */
@Injectable()
export class RefundService {
	constructor(
		private readonly db: DatabaseService,
		private readonly audit: AuditLogService,
		private readonly clock: Clock,
		private readonly config: Configuration,
		private readonly scope: AccessScopeService,
		private readonly outbox: OutboxService,
		private readonly gateways: GatewayRegistry,
		private readonly health: GatewayHealthService,
		private readonly processing: PaymentProcessingService,
		private readonly pagination: PaginationService,
	) {}

	async create(auth: AuthContext, key: string, dto: CreateRefundDto): Promise<RefundDto> {
		const payment = await this.db.payment.findFirst({
			where: { id: dto.paymentId, ...(await this.scope.paymentWhere(auth)) },
		})

		if (!payment) throw new AppException('NOT_FOUND', 'Payment not found.')

		const requestHash = createHash('sha256')
			.update(JSON.stringify([dto.paymentId, dto.attemptId, dto.amount, dto.reason]))
			.digest('hex')
		const entries: AuditEntry[] = []

		const refund = await this.db
			.$transaction(tx => this.reserve(tx, auth, key, requestHash, payment.invoiceId, dto, entries))
			.catch((error: unknown) => {
				if (
					error instanceof Error &&
					'code' in error &&
					(error as CodedError).code === UNIQUE_VIOLATION
				)
					throw new AppException(
						'IDEMPOTENCY_KEY_IN_FLIGHT',
						'A request with this Idempotency-Key is still being processed.',
					)

				throw error
			})

		this.audit.announce(entries)

		return toDto(refund)
	}

	async list(auth: AuthContext, query: QueryRefundDto): Promise<Paginated<RefundDto>> {
		const window = this.pagination.resolve(query)
		const where: Prisma.RefundWhereInput = {
			payment: await this.scope.paymentWhere(auth),
			...(query.status ? { status: query.status } : {}),
			...(query.paymentId ? { paymentId: query.paymentId } : {}),
		}
		const [rows, total] = await this.db.$transaction([
			this.db.refund.findMany({
				where,
				orderBy: toOrderBy(query.sort, '-createdAt'),
				skip: window.skip,
				take: window.take,
			}),
			this.db.refund.count({ where }),
		])

		return this.pagination.build(rows.map(toDto), total, window)
	}

	/** The outbox handler: asks the provider, then settles through the shared processing. Safe to run twice. */
	async sendToProvider(refundId: string): Promise<void> {
		const refund = await this.db.refund.findUniqueOrThrow({ where: { id: refundId } })

		// Already answered, or already sent and waiting for the provider's event.
		if (refund.status !== RefundStatus.PENDING || refund.providerRefundId) return

		const attempt = await this.db.paymentAttempt.findUniqueOrThrow({
			where: { id: refund.attemptId },
		})

		if (!attempt.providerReference) throw new Error('no_reference')

		const adapter = this.gateways.get(refund.gateway)
		const reference = attempt.providerReference
		const answer = await callProvider(this.config.gatewayTimeoutMs, signal =>
			adapter.createRefund(
				{
					refundId: refund.id,
					attemptId: attempt.id,
					providerReference: reference,
					amountMinor: refund.amountMinor,
					currency: refund.currency,
				},
				signal,
			),
		).catch(async (error: unknown) => {
			await this.health
				.recordFailure(refund.gateway, 'refund_error', this.clock.now())
				.catch(() => undefined)

			throw error
		})

		await this.health.recordSuccess(refund.gateway, this.clock.now()).catch(() => undefined)

		// Written once, in its own statement, outside the lock order (prisma/AGENTS.md).
		if (answer.providerRefundId)
			await this.db.refund.update({
				where: { id: refund.id },
				data: { providerRefundId: answer.providerRefundId },
			})

		if (answer.status === 'pending') return

		const event: GatewayEvent = {
			id: `refund-sync:${refund.id}:${answer.status}`,
			type: `refund.${answer.status}`,
			createdAt: this.clock.now(),
			kind: answer.status === 'succeeded' ? 'refund_succeeded' : 'refund_failed',
			attemptId: refund.attemptId,
			providerReference: null,
			amountMinor: refund.amountMinor,
			currency: refund.currency,
			refundId: refund.id,
			providerRefundId: answer.providerRefundId,
			payload: { source: 'refund.create', failureCode: answer.failureCode },
		}

		await this.processing.process(refund.gateway, event, 'refund')
	}

	// One transaction: checks, the reservation of the money, the idempotency record, the audit row and the job.
	private async reserve(
		tx: Prisma.TransactionClient,
		auth: AuthContext,
		key: string,
		requestHash: string,
		invoiceId: string,
		dto: CreateRefundDto,
		entries: AuditEntry[],
	): Promise<Refund> {
		entries.length = 0

		// Lock order: invoice, payment, allocation, attempt.
		await tx.$queryRaw`SELECT id FROM invoices WHERE id = ${invoiceId}::uuid FOR NO KEY UPDATE`
		await tx.$queryRaw`SELECT id FROM payments WHERE id = ${dto.paymentId}::uuid FOR NO KEY UPDATE`

		const allocation = await tx.allocation.findFirst({ where: { paymentId: dto.paymentId } })

		if (allocation)
			await tx.$queryRaw`SELECT id FROM allocations WHERE id = ${allocation.id}::uuid FOR NO KEY UPDATE`

		await tx.$queryRaw`SELECT id FROM payment_attempts WHERE id = ${dto.attemptId}::uuid FOR NO KEY UPDATE`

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

			return tx.refund.findUniqueOrThrow({ where: { id: known.resourceId as string } })
		}

		if (known) await tx.idempotencyKey.delete({ where: { id: known.id } })

		const payment = await tx.payment.findUniqueOrThrow({ where: { id: dto.paymentId } })
		const attempt = await tx.paymentAttempt.findFirst({
			where: { id: dto.attemptId, paymentId: dto.paymentId },
		})

		if (!attempt || attempt.status !== AttemptStatus.SUCCEEDED)
			throw new AppException(
				'UNPROCESSABLE',
				'Only a succeeded attempt of this payment can be refunded.',
			)

		if (!this.gateways.has(attempt.gateway))
			throw new AppException('SERVICE_UNAVAILABLE', 'This payment method cannot refund right now.')

		const amount = BigInt(dto.amount)
		const excess = dto.reason === RefundReason.EXCESS_COLLECTION
		const tooMuch = () =>
			new AppException(
				'REFUND_EXCEEDS_REFUNDABLE',
				'The amount is more than can still be refunded.',
			)

		if (amount > attempt.amountMinor - attempt.refundedMinor) throw tooMuch()

		if (
			excess
				? amount > payment.excessMinor
				: !allocation || amount > allocation.amountMinor - allocation.reversedMinor
		)
			throw tooMuch()

		const refund = await tx.refund.create({
			data: {
				paymentId: payment.id,
				attemptId: attempt.id,
				invoiceId,
				allocationId: excess ? null : (allocation?.id ?? null),
				gateway: attempt.gateway,
				amountMinor: amount,
				currency: payment.currency,
				status: RefundStatus.PENDING,
				reason: dto.reason,
				allocationReversedMinor: excess ? 0n : amount,
				excessPortionMinor: excess ? amount : 0n,
				requestedById: auth.userId,
			},
		})

		if (!excess && allocation)
			await tx.allocation.update({
				where: { id: allocation.id },
				data: { reversedMinor: { increment: amount } },
			})

		await tx.payment.update({
			where: { id: payment.id },
			data: {
				refundedMinor: { increment: amount },
				...(excess ? { excessMinor: { decrement: amount } } : {}),
			},
		})
		await tx.paymentAttempt.update({
			where: { id: attempt.id },
			data: { refundedMinor: { increment: amount } },
		})
		await tx.idempotencyKey.create({
			data: {
				userId: auth.userId,
				scope: SCOPE,
				key,
				requestHash,
				status: IdempotencyStatus.COMPLETED,
				resourceType: 'refund',
				resourceId: refund.id,
				expiresAt: new Date(now.getTime() + KEY_TTL_MS),
			},
		})
		entries.push({
			action: 'CREATE',
			entity: 'refund',
			entityId: refund.id,
			newData: {
				paymentId: payment.id,
				attemptId: attempt.id,
				amountMinor: amount.toString(),
				reason: dto.reason.toLowerCase(),
				status: 'pending',
			},
		})
		await this.audit.recordInTransaction(tx, entries)
		await this.outbox.enqueue(tx, {
			type: REFUND_JOB,
			aggregateType: 'refund',
			aggregateId: refund.id,
			payload: {},
		})

		return refund
	}
}
