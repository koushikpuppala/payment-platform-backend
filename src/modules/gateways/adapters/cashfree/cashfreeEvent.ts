import { createHash } from 'node:crypto'
import { fromRupees } from '../../../../common/utils/rupees.js'
import { Currency } from '../../../../generated/prisma/client.js'
import type { CashfreeWebhookBody } from '../../../../types/cashfree.js'
import type { GatewayEvent, GatewayEventKind } from '../../../../types/gateway.js'

const kindOf = (
	type: string | undefined,
	status: string | undefined,
	refundStatus: string | undefined,
): GatewayEventKind => {
	if (type === 'REFUND_STATUS_WEBHOOK') {
		if (refundStatus === 'SUCCESS') return 'refund_succeeded'

		return refundStatus === 'CANCELLED' || refundStatus === 'FAILED' ? 'refund_failed' : 'ignored'
	}

	if (type !== 'PAYMENT_LINK_EVENT') return 'ignored'

	switch (status) {
		case 'PAID':
			return 'payment_succeeded'
		case 'EXPIRED':
			return 'payment_expired'
		case 'CANCELLED':
			return 'payment_failed'
		default:
			// PARTIALLY_PAID and every other status: stored, nothing to apply.
			return 'ignored'
	}
}

/**
 * Cashfree's webhook body to our event (spec 0008 A-AC-3). `amountMinor` is what was actually paid, so a link paid in
 * part fails the shared amount check. The dedupe key is the SHA 256 of the signed bytes.
 */
export const toGatewayEvent = (rawBody: Buffer, body: CashfreeWebhookBody): GatewayEvent => {
	const link = body.data
	const refund = body.data?.refund
	const currency = (link?.link_currency ?? refund?.refund_currency)?.toUpperCase()

	return {
		id: createHash('sha256').update(rawBody).digest('hex'),
		type: `${body.type ?? 'UNKNOWN'}:${link?.link_status ?? refund?.refund_status ?? ''}`,
		createdAt: body.event_time ? new Date(body.event_time) : new Date(0),
		kind: kindOf(body.type, link?.link_status, refund?.refund_status),
		attemptId: link?.link_notes?.attempt_id ?? null,
		providerReference: link?.link_id ?? null,
		refundId: refund?.refund_id ?? null,
		providerRefundId: refund?.cf_refund_id !== undefined ? String(refund.cf_refund_id) : null,
		amountMinor: refund ? fromRupees(refund.refund_amount) : fromRupees(link?.link_amount_paid),
		currency:
			currency && (Object.values(Currency) as string[]).includes(currency)
				? (currency as Currency)
				: null,
		payload: body,
	}
}
