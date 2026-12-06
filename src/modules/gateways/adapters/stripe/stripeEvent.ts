import type Stripe from 'stripe'
import { Currency } from '../../../../generated/prisma/client.js'
import type { GatewayEvent, GatewayEventKind } from '../../../../types/gateway.js'

const CURRENCIES: readonly string[] = Object.values(Currency)

const asCurrency = (value: string | undefined): Currency | null =>
	value && CURRENCIES.includes(value) ? (value as Currency) : null

// Only these four Checkout events change a payment. Every other Stripe event is stored and ignored (AC-8).
const kindOf = (event: Stripe.Event, session: Stripe.Checkout.Session | null): GatewayEventKind => {
	switch (event.type) {
		case 'checkout.session.completed':
			return session?.payment_status === 'paid' ? 'payment_succeeded' : 'payment_pending'
		case 'checkout.session.async_payment_succeeded':
			return 'payment_succeeded'
		case 'checkout.session.async_payment_failed':
			return 'payment_failed'
		case 'checkout.session.expired':
			return 'payment_expired'
		case 'refund.updated':
		case 'refund.failed': {
			const refund = event.data.object as Stripe.Refund

			if (refund.status === 'succeeded') return 'refund_succeeded'

			return refund.status === 'failed' || refund.status === 'canceled'
				? 'refund_failed'
				: 'ignored'
		}
		default:
			return 'ignored'
	}
}

/** Stripe's event to ours. Stripe's currency is lowercase, ours is upper case, and an unknown one becomes null. */
export const toGatewayEvent = (event: Stripe.Event): GatewayEvent => {
	const refund = event.type.startsWith('refund.') ? (event.data.object as Stripe.Refund) : null
	const session = event.type.startsWith('checkout.session.')
		? (event.data.object as Stripe.Checkout.Session)
		: null
	return {
		id: event.id,
		type: event.type,
		createdAt: new Date(event.created * 1000),
		kind: kindOf(event, session),
		attemptId: session?.metadata?.attempt_id ?? null,
		refundId: refund?.metadata?.refund_id ?? null,
		providerRefundId: refund?.id ?? null,
		providerReference: session?.id ?? null,
		amountMinor:
			refund?.amount !== undefined
				? BigInt(refund.amount)
				: session?.amount_total === null || session?.amount_total === undefined
					? null
					: BigInt(session.amount_total),
		currency: asCurrency((session?.currency ?? refund?.currency)?.toUpperCase()),
		payload: event,
	}
}
