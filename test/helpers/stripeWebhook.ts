import { createHmac } from 'node:crypto'
import type { INestApplication } from '@nestjs/common'
import request from 'supertest'
import { TEST_WEBHOOK_SECRET } from './fakeGateway.js'

let counter = 0

/** One Checkout Session as Stripe sends it inside an event (only the fields the backend reads). */
export type SessionFields = {
	id: string
	attemptId?: string
	amountTotal: number
	currency?: string
	paymentStatus?: 'paid' | 'unpaid'
}

/**
 * Stripe's real signature: `t=<unix seconds>,v1=<hex HMAC SHA256 of "<t>.<exact body>">` (what
 * `stripe.webhooks.generateTestHeaderString` produces), made here so the test needs no SDK import.
 */
export const signBody = (body: string, secret = TEST_WEBHOOK_SECRET, at = Date.now()): string => {
	const t = Math.floor(at / 1000)

	return `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`
}

/** A signed Checkout event. `body` is exactly what is posted, so a test can pick its own spacing. */
export const checkoutEvent = (
	type: string,
	session: SessionFields,
	options: { id?: string; secret?: string; at?: number; spaced?: boolean } = {},
) => {
	counter += 1

	const event = {
		id: options.id ?? `evt_test_${counter}`,
		object: 'event',
		api_version: '2025-01-01',
		created: Math.floor((options.at ?? Date.now()) / 1000),
		type,
		data: {
			object: {
				id: session.id,
				object: 'checkout.session',
				amount_total: session.amountTotal,
				currency: session.currency ?? 'inr',
				payment_status: session.paymentStatus ?? 'paid',
				metadata: session.attemptId ? { attempt_id: session.attemptId } : {},
			},
		},
	}
	// Odd spacing and indentation: a body parsed and written back would no longer match its signature.
	const body = options.spaced
		? `\n\n  ${JSON.stringify(event, null, 3)}  \n`
		: JSON.stringify(event)

	return { id: event.id, body, header: signBody(body, options.secret, options.at) }
}

export const postWebhook = (app: INestApplication, body: string, header?: string) => {
	const call = request(app.getHttpServer())
		.post('/api/v1/webhooks/stripe')
		.set('content-type', 'application/json')

	return (header ? call.set('stripe-signature', header) : call).send(body)
}

/** A signed Stripe `refund.updated` event for one of our refunds (our id rides in the metadata). */
export const refundEvent = (
	refund: {
		id: string
		providerId?: string
		/** `null` leaves the amount out, as a malformed event would. */
		amount: number | null
		currency?: string
		status: 'succeeded' | 'failed' | 'pending'
	},
	options: { id?: string } = {},
) => {
	counter += 1

	const event = {
		id: options.id ?? `evt_refund_${counter}`,
		object: 'event',
		api_version: '2025-01-01',
		created: Math.floor(Date.now() / 1000),
		type: 'refund.updated',
		data: {
			object: {
				id: refund.providerId ?? 're_test_1',
				object: 'refund',
				...(refund.amount === null ? {} : { amount: refund.amount }),
				currency: refund.currency ?? 'inr',
				status: refund.status,
				metadata: { refund_id: refund.id },
			},
		},
	}
	const body = JSON.stringify(event)

	return { id: event.id, body, header: signBody(body) }
}
