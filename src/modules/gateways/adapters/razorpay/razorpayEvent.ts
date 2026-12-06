import { createHash } from 'node:crypto'
import { Currency } from '../../../../generated/prisma/client.js'
import type { GatewayEvent, GatewayEventKind } from '../../../../types/gateway.js'
import type { RazorpayWebhookBody } from '../../../../types/razorpay.js'

const kindOf = (event: string, status: string | undefined): GatewayEventKind => {
	switch (event) {
		// A link paid in full. `amountMinor` below is `amount_paid`, so a part payment fails the shared amount check.
		case 'payment_link.paid':
			return status === 'paid' ? 'payment_succeeded' : 'ignored'
		case 'payment_link.expired':
			return 'payment_expired'
		case 'payment_link.cancelled':
			return 'payment_failed'
		case 'refund.processed':
			return 'refund_succeeded'
		case 'refund.failed':
			return 'refund_failed'
		default:
			// payment_link.partially_paid and every other event: stored, nothing to apply.
			return 'ignored'
	}
}

/**
 * Razorpay's webhook body to our event (spec 0007 child 0004 AC-6). The dedupe key is the SHA 256 of the signed bytes:
 * the `X-Razorpay-Event-Id` header is not covered by the signature, so it could be replayed with fresh ids.
 */
export const toGatewayEvent = (rawBody: Buffer, body: RazorpayWebhookBody): GatewayEvent => {
	const link = body.payload?.payment_link?.entity
	const refund = body.payload?.refund?.entity
	const currency = (link?.currency ?? refund?.currency)?.toUpperCase()

	return {
		id: createHash('sha256').update(rawBody).digest('hex'),
		type: body.event,
		createdAt: new Date((body.created_at ?? 0) * 1000),
		kind: kindOf(body.event, link?.status),
		attemptId: link?.notes?.attempt_id ?? null,
		providerReference: link?.id ?? null,
		refundId: refund?.notes?.refund_id ?? null,
		providerRefundId: refund?.id ?? null,
		amountMinor:
			typeof refund?.amount === 'number'
				? BigInt(refund.amount)
				: typeof link?.amount_paid === 'number'
					? BigInt(link.amount_paid)
					: null,
		currency:
			currency && (Object.values(Currency) as string[]).includes(currency)
				? (currency as Currency)
				: null,
		payload: body,
	}
}
