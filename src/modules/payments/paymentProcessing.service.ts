import { Injectable } from '@nestjs/common'
import { Clock } from '../../common/clock/clock.js'
import { minMinor } from '../../common/utils/money.js'
import { LoggerService } from '../../common/logger/logger.service.js'
import { DatabaseService } from '../../database/database.service.js'
import {
	AttemptStatus,
	type Gateway,
	InvoiceStatus,
	type Payment,
	type PaymentAttempt,
	PaymentEventOutcome,
	PaymentStatus,
	Prisma,
	type Invoice,
} from '../../generated/prisma/client.js'
import type { AuditEntry } from '../../types/audit.js'
import type { GatewayEvent, RefundEventPayload } from '../../types/gateway.js'
import type { ProcessResult } from '../../types/payment.js'
import { AuditLogService } from '../auditLog/auditLog.service.js'
import { settleRefund } from './refundSettlement.js'
import { outstandingMinor } from '../invoices/invoice.mapper.js'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const IN_FLIGHT: AttemptStatus[] = [AttemptStatus.CREATED, AttemptStatus.PENDING]

/**
 * Applies one verified provider event (spec 0006 child 0003). Storing the event and processing it happen in one
 * transaction (AC-3): the event row goes in with no ids, the invoice, payment and attempt are locked in that
 * order, then the rules run and the ids and the outcome are filled in. If anything throws, everything rolls
 * back, the route answers 500, and the provider's retry processes the event normally. Money changes only here,
 * only for a signed event, and an event id is applied at most once. No network call happens inside it.
 */
@Injectable()
export class PaymentProcessingService {
	constructor(
		private readonly db: DatabaseService,
		private readonly audit: AuditLogService,
		private readonly clock: Clock,
		private readonly logger: LoggerService,
	) {}

	/**
	 * `actor` names who caused the change in the audit rows when it was not a webhook: `reconcile` for the scheduled
	 * run, `user:<id>` for a manual one (spec 0008 E-AC-4). A webhook leaves it out.
	 */
	async process(gateway: Gateway, event: GatewayEvent, actor?: string): Promise<ProcessResult> {
		const entries: AuditEntry[] = []

		const result = await this.db
			.$transaction(tx => this.run(tx, gateway, event, entries, actor))
			.catch((error: unknown) => {
				// Two deliveries of one event at the same moment: the loser meets the unique key. The winner
				// holds the event, so this one is a repeat.
				if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')
					return { duplicate: true } as const

				throw error
			})

		this.audit.announce(entries)

		this.logger.log('Payment event processed', 'PaymentProcessing', {
			eventType: event.type,
			...(result.duplicate
				? { outcome: 'duplicate_event' }
				: { outcome: result.outcome, paymentId: result.paymentId, attemptId: result.attemptId }),
		})

		return result
	}

	private async run(
		tx: Prisma.TransactionClient,
		gateway: Gateway,
		event: GatewayEvent,
		entries: AuditEntry[],
		actor?: string,
	): Promise<ProcessResult> {
		entries.length = 0

		const known = await tx.paymentEvent.findUnique({
			where: { gateway_dedupeKey: { gateway, dedupeKey: event.id } },
			select: { id: true },
		})

		if (known) return { duplicate: true }

		const row = await tx.paymentEvent.create({
			data: {
				gateway,
				dedupeKey: event.id,
				eventType: event.type,
				payload: JSON.parse(JSON.stringify(event.payload)) as Prisma.InputJsonValue,
				providerEventAt: event.createdAt,
			},
		})
		const now = this.clock.now()
		const finish = async (
			outcome: PaymentEventOutcome,
			attempt: PaymentAttempt | null,
			processingError?: string,
		): Promise<ProcessResult> => {
			await tx.paymentEvent.update({
				where: { id: row.id },
				data: {
					processedAt: now,
					outcome,
					processingError,
					paymentId: attempt?.paymentId ?? null,
					attemptId: attempt?.id ?? null,
				},
			})
			if (actor) for (const entry of entries) entry.actor = actor

			await this.audit.recordInTransaction(tx, entries)

			return {
				duplicate: false,
				outcome,
				paymentId: attempt?.paymentId ?? null,
				attemptId: attempt?.id ?? null,
			}
		}

		// Any other event type has nothing to apply (AC-8).
		if (event.kind === 'ignored') return finish(PaymentEventOutcome.DUPLICATE_STATE, null)

		if (event.kind === 'refund_succeeded' || event.kind === 'refund_failed')
			return this.applyRefundEvent(tx, gateway, event, entries, now, finish)

		const found = await this.findAttempt(tx, gateway, event)

		if (!found) return finish(PaymentEventOutcome.UNMATCHED, null)

		const payment0 = await tx.payment.findUniqueOrThrow({ where: { id: found.paymentId } })

		// The lock order of the root rules: invoice, payment, attempt (this slice has no allocation to lock).
		await tx.$queryRaw`SELECT id FROM invoices WHERE id = ${payment0.invoiceId}::uuid FOR NO KEY UPDATE`
		await tx.$queryRaw`SELECT id FROM payments WHERE id = ${payment0.id}::uuid FOR NO KEY UPDATE`
		await tx.$queryRaw`SELECT id FROM payment_attempts WHERE id = ${found.id}::uuid FOR NO KEY UPDATE`

		const invoice = await tx.invoice.findUniqueOrThrow({ where: { id: payment0.invoiceId } })
		const payment = await tx.payment.findUniqueOrThrow({ where: { id: payment0.id } })
		const attempt = await tx.paymentAttempt.findUniqueOrThrow({ where: { id: found.id } })

		if (this.mismatch(event, attempt)) {
			this.logger.error('Payment event does not match its attempt', 'PaymentProcessing', {
				eventType: event.type,
				paymentId: payment.id,
				attemptId: attempt.id,
			})

			return finish(PaymentEventOutcome.FAILED, attempt, 'amount_mismatch')
		}

		switch (event.kind) {
			case 'payment_succeeded':
				return finish(await this.applySuccess(tx, payment, attempt, invoice, now, entries), attempt)
			case 'payment_failed':
				return finish(
					await this.applyFailure(tx, payment, attempt, 'payment_failed', now, entries),
					attempt,
				)
			case 'payment_expired':
				return finish(
					await this.applyFailure(tx, payment, attempt, 'expired', now, entries),
					attempt,
				)
			default:
				// A delayed payment method that is not paid yet: nothing to change (AC-6).
				return finish(PaymentEventOutcome.DUPLICATE_STATE, attempt)
		}
	}

	/**
	 * A refund event (spec 0008 F-AC-4). The refund is found by our id from the metadata, else by the provider's refund
	 * id. Locks follow the root order: invoice, payment, allocation, attempt, refund. A refund that is no longer pending is
	 * not touched: the same answer again is a repeat, the opposite answer is stale. An amount that differs from the
	 * refund's is recorded as a mismatch and changes nothing.
	 */
	private async applyRefundEvent(
		tx: Prisma.TransactionClient,
		gateway: Gateway,
		event: GatewayEvent,
		entries: AuditEntry[],
		now: Date,
		finish: (
			outcome: PaymentEventOutcome,
			attempt: PaymentAttempt | null,
			error?: string,
		) => Promise<ProcessResult>,
	): Promise<ProcessResult> {
		const known =
			event.refundId && UUID.test(event.refundId)
				? await tx.refund.findFirst({ where: { id: event.refundId, gateway } })
				: event.providerRefundId
					? await tx.refund.findFirst({
							where: { gateway, providerRefundId: event.providerRefundId },
						})
					: null

		if (!known) return finish(PaymentEventOutcome.UNMATCHED, null)

		await tx.$queryRaw`SELECT id FROM invoices WHERE id = ${known.invoiceId}::uuid FOR NO KEY UPDATE`
		await tx.$queryRaw`SELECT id FROM payments WHERE id = ${known.paymentId}::uuid FOR NO KEY UPDATE`

		if (known.allocationId)
			await tx.$queryRaw`SELECT id FROM allocations WHERE id = ${known.allocationId}::uuid FOR NO KEY UPDATE`

		await tx.$queryRaw`SELECT id FROM payment_attempts WHERE id = ${known.attemptId}::uuid FOR NO KEY UPDATE`
		await tx.$queryRaw`SELECT id FROM refunds WHERE id = ${known.id}::uuid FOR NO KEY UPDATE`

		const refund = await tx.refund.findUniqueOrThrow({ where: { id: known.id } })
		const attempt = await tx.paymentAttempt.findUniqueOrThrow({ where: { id: refund.attemptId } })

		// A missing amount is refused, but a missing currency is allowed: not every provider repeats it on a refund event.
		if (
			event.amountMinor === null ||
			event.amountMinor !== refund.amountMinor ||
			(event.currency !== null && event.currency !== refund.currency)
		)
			return finish(PaymentEventOutcome.FAILED, attempt, 'amount_mismatch')

		const wanted = event.kind === 'refund_succeeded' ? 'SUCCEEDED' : 'FAILED'

		if (refund.status === 'SUCCEEDED' && wanted === 'FAILED') {
			// Stripe can move a refund from succeeded to failed later (a closed card). The ledger already says the
			// customer got the money, so flag it for a person instead of dropping it quietly.
			this.logger.error('A refund failed after it succeeded', 'PaymentProcessing', {
				refundId: refund.id,
				gateway,
			})

			return finish(PaymentEventOutcome.FAILED, attempt, 'refund_reversed_after_success')
		}

		if (refund.status !== 'PENDING')
			return finish(
				refund.status === wanted ? PaymentEventOutcome.DUPLICATE_STATE : PaymentEventOutcome.STALE,
				attempt,
			)

		// The provider may say why it failed. Only a short code of letters is kept, never free text.
		const said = (event.payload as RefundEventPayload)?.failureCode
		const code = said && /^[a-z_]{1,40}$/.test(said) ? said : undefined

		await settleRefund(
			tx,
			refund,
			event.kind === 'refund_succeeded' ? 'succeeded' : 'failed',
			now,
			entries,
			code,
		)

		// Every row that moved was changed by this one event: keep the provider's own id on the refund for support.
		if (event.providerRefundId && !refund.providerRefundId)
			await tx.refund.update({
				where: { id: refund.id },
				data: { providerRefundId: event.providerRefundId },
			})

		return finish(PaymentEventOutcome.APPLIED, attempt)
	}

	// Our own id in the metadata first, then the provider's session id. Both present must name the same attempt.
	private async findAttempt(
		tx: Prisma.TransactionClient,
		gateway: Gateway,
		event: GatewayEvent,
	): Promise<PaymentAttempt | null> {
		const byId =
			event.attemptId && UUID.test(event.attemptId)
				? await tx.paymentAttempt.findFirst({ where: { id: event.attemptId, gateway } })
				: null
		const byReference = event.providerReference
			? await tx.paymentAttempt.findFirst({
					where: { gateway, providerReference: event.providerReference },
				})
			: null

		if (byId && byReference && byId.id !== byReference.id) return null

		return byId ?? byReference
	}

	// What the provider says must equal what we asked for. A success event with no amount cannot be trusted either.
	private mismatch(event: GatewayEvent, attempt: PaymentAttempt): boolean {
		// Only a success moves money, so only a success is checked. An expiry or a cancellation reports an amount paid of 0,
		// which is not a mismatch: it must close the attempt, or the payment could never be retried.
		if (event.kind !== 'payment_succeeded') return false

		return (
			event.amountMinor === null ||
			event.amountMinor !== attempt.amountMinor ||
			event.currency === null ||
			event.currency !== attempt.currency
		)
	}

	private async applySuccess(
		tx: Prisma.TransactionClient,
		payment: Payment,
		attempt: PaymentAttempt,
		invoice: Invoice,
		now: Date,
		entries: AuditEntry[],
	): Promise<PaymentEventOutcome> {
		// The same attempt reported twice under two event ids: already counted.
		if (attempt.status === AttemptStatus.SUCCEEDED) return PaymentEventOutcome.DUPLICATE_STATE

		const amount = attempt.amountMinor

		await tx.paymentAttempt.update({
			where: { id: attempt.id },
			data: {
				status: AttemptStatus.SUCCEEDED,
				completedAt: now,
				failureCode: null,
				failureMessage: null,
			},
		})
		entries.push({
			action: 'UPDATE',
			entity: 'payment_attempt',
			entityId: attempt.id,
			oldData: { status: attempt.status.toLowerCase() },
			newData: { status: 'succeeded' },
		})

		// A second success for a payment that is already paid: kept as excess money until a refund handles it.
		if (payment.status === PaymentStatus.PAID) {
			await tx.payment.update({
				where: { id: payment.id },
				data: { collectedMinor: { increment: amount }, excessMinor: { increment: amount } },
			})
			entries.push({
				action: 'UPDATE',
				entity: 'payment',
				entityId: payment.id,
				oldData: { collectedMinor: payment.collectedMinor.toString() },
				newData: {
					collectedMinor: (payment.collectedMinor + amount).toString(),
					excessMinor: (payment.excessMinor + amount).toString(),
				},
			})
			this.logger.warn('A second payment arrived for a paid payment', 'PaymentProcessing', {
				paymentId: payment.id,
				attemptId: attempt.id,
			})

			return PaymentEventOutcome.APPLIED
		}

		// The most the invoice can still take, read under the lock (AC-5). Void and paid invoices take nothing.
		const owed = outstandingMinor(invoice)
		const allocated = minMinor(amount, owed)

		await tx.payment.update({
			where: { id: payment.id },
			data: {
				status: PaymentStatus.PAID,
				collectedMinor: { increment: amount },
				excessMinor: { increment: amount - allocated },
			},
		})
		entries.push({
			action: 'UPDATE',
			entity: 'payment',
			entityId: payment.id,
			oldData: { status: payment.status.toLowerCase() },
			newData: {
				status: 'paid',
				collectedMinor: (payment.collectedMinor + amount).toString(),
				excessMinor: (payment.excessMinor + amount - allocated).toString(),
			},
		})

		// A late success for an old attempt can arrive while a newer checkout is still open. Close it here, so the
		// customer is not handed a second page to pay on (the provider's own page is not touched inside a transaction).
		const others = await tx.paymentAttempt.findMany({
			where: { paymentId: payment.id, id: { not: attempt.id }, status: { in: IN_FLIGHT } },
		})

		for (const other of others) {
			await tx.paymentAttempt.update({
				where: { id: other.id },
				data: { status: AttemptStatus.FAILED, failureCode: 'payment_settled', completedAt: now },
			})
			entries.push({
				action: 'UPDATE',
				entity: 'payment_attempt',
				entityId: other.id,
				oldData: { status: other.status.toLowerCase() },
				newData: { status: 'failed', failureCode: 'payment_settled' },
			})
		}

		if (allocated > 0n) {
			const allocation = await tx.allocation.create({
				data: {
					paymentId: payment.id,
					invoiceId: invoice.id,
					currency: invoice.currency,
					amountMinor: allocated,
				},
			})
			const nowAllocated = invoice.allocatedMinor + allocated
			const settled = nowAllocated + invoice.creditedMinor === invoice.totalMinor

			await tx.invoice.update({
				where: { id: invoice.id },
				data: {
					allocatedMinor: { increment: allocated },
					...(settled ? { status: InvoiceStatus.PAID } : {}),
				},
			})
			entries.push(
				{
					action: 'CREATE',
					entity: 'allocation',
					entityId: allocation.id,
					newData: {
						paymentId: payment.id,
						invoiceId: invoice.id,
						amountMinor: allocated.toString(),
					},
				},
				{
					action: 'UPDATE',
					entity: 'invoice',
					entityId: invoice.id,
					oldData: {
						allocatedMinor: invoice.allocatedMinor.toString(),
						status: invoice.status.toLowerCase(),
					},
					newData: {
						allocatedMinor: nowAllocated.toString(),
						status: settled ? 'paid' : invoice.status.toLowerCase(),
					},
				},
			)
		}

		return PaymentEventOutcome.APPLIED
	}

	private async applyFailure(
		tx: Prisma.TransactionClient,
		payment: Payment,
		attempt: PaymentAttempt,
		failureCode: 'payment_failed' | 'expired',
		now: Date,
		entries: AuditEntry[],
	): Promise<PaymentEventOutcome> {
		// A failure after a success, or for an attempt that is no longer in flight, changes nothing (AC-7).
		if (!IN_FLIGHT.includes(attempt.status)) return PaymentEventOutcome.STALE

		await tx.paymentAttempt.update({
			where: { id: attempt.id },
			data: { status: AttemptStatus.FAILED, failureCode, completedAt: now },
		})
		entries.push({
			action: 'UPDATE',
			entity: 'payment_attempt',
			entityId: attempt.id,
			oldData: { status: attempt.status.toLowerCase() },
			newData: { status: 'failed', failureCode },
		})

		// This was the only attempt allowed in flight, so the payment has none left (AC-6).
		if (payment.status === PaymentStatus.PENDING) {
			await tx.payment.update({ where: { id: payment.id }, data: { status: PaymentStatus.FAILED } })
			entries.push({
				action: 'UPDATE',
				entity: 'payment',
				entityId: payment.id,
				oldData: { status: 'pending' },
				newData: { status: 'failed' },
			})
		}

		return PaymentEventOutcome.APPLIED
	}
}
