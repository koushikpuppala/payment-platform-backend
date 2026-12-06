import {
	InvoiceStatus,
	type Prisma,
	type Refund,
	RefundStatus,
} from '../../generated/prisma/client.js'
import type { AuditEntry } from '../../types/audit.js'

/**
 * Settles a pending refund inside a transaction that already holds the locks (spec 0008 F-AC-4), in the lock order
 * invoice, payment, allocation, attempt, refund. Plain functions with no state, shared by the provider event path.
 *
 * Succeeded: the refund moves the same amount from `allocated` to `credited` on the invoice, so what is still owed never
 * rises and the invoice never reopens, and a credit note is issued for the reversed part. The counters (allocation
 * `reversed`, payment and attempt `refunded`, payment `excess`) were already moved when the refund was created.
 * Failed: those counters are given back and nothing else changes.
 */
export const settleRefund = async (
	tx: Prisma.TransactionClient,
	refund: Refund,
	outcome: 'succeeded' | 'failed',
	now: Date,
	entries: AuditEntry[],
	failureCode?: string,
): Promise<void> => {
	if (outcome === 'failed') {
		await tx.refund.update({
			where: { id: refund.id },
			data: {
				status: RefundStatus.FAILED,
				failureCode: failureCode ?? 'refund_failed',
				completedAt: now,
			},
		})

		if (refund.allocationId && refund.allocationReversedMinor > 0n)
			await tx.allocation.update({
				where: { id: refund.allocationId },
				data: { reversedMinor: { decrement: refund.allocationReversedMinor } },
			})

		await tx.payment.update({
			where: { id: refund.paymentId },
			data: {
				refundedMinor: { decrement: refund.amountMinor },
				excessMinor: { increment: refund.excessPortionMinor },
			},
		})
		await tx.paymentAttempt.update({
			where: { id: refund.attemptId },
			data: { refundedMinor: { decrement: refund.amountMinor } },
		})
		entries.push({
			action: 'UPDATE',
			entity: 'refund',
			entityId: refund.id,
			oldData: { status: 'pending' },
			newData: { status: 'failed', failureCode: failureCode ?? 'refund_failed' },
		})

		return
	}

	await tx.refund.update({
		where: { id: refund.id },
		data: { status: RefundStatus.SUCCEEDED, completedAt: now },
	})
	entries.push({
		action: 'UPDATE',
		entity: 'refund',
		entityId: refund.id,
		oldData: { status: 'pending' },
		newData: { status: 'succeeded' },
	})

	if (refund.allocationReversedMinor === 0n) return

	const invoice = await tx.invoice.update({
		where: { id: refund.invoiceId },
		data: {
			allocatedMinor: { decrement: refund.allocationReversedMinor },
			creditedMinor: { increment: refund.allocationReversedMinor },
		},
	})
	const note = await tx.creditNote.create({
		data: {
			invoiceId: refund.invoiceId,
			refundId: refund.id,
			currency: refund.currency,
			amountMinor: refund.allocationReversedMinor,
			issuedAt: now,
		},
	})

	// Fully credited: nothing of the invoice is left as money received.
	if (invoice.creditedMinor === invoice.totalMinor)
		await tx.invoice.update({ where: { id: invoice.id }, data: { status: InvoiceStatus.CREDITED } })

	entries.push(
		{
			action: 'CREATE',
			entity: 'credit_note',
			entityId: note.id,
			newData: {
				invoiceId: refund.invoiceId,
				amountMinor: refund.allocationReversedMinor.toString(),
			},
		},
		{
			action: 'UPDATE',
			entity: 'invoice',
			entityId: refund.invoiceId,
			oldData: {
				allocatedMinor: (invoice.allocatedMinor + refund.allocationReversedMinor).toString(),
				creditedMinor: (invoice.creditedMinor - refund.allocationReversedMinor).toString(),
			},
			newData: {
				allocatedMinor: invoice.allocatedMinor.toString(),
				creditedMinor: invoice.creditedMinor.toString(),
			},
		},
	)
}
