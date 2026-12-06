import type { Invoice, Payment, PaymentAttempt } from '../generated/prisma/client.js'

/** What `checkout_data` holds on an attempt that has a hosted page. */
export type CheckoutData = {
	url: string
	/** ISO 8601 UTC. */
	expiresAt: string
}

/**
 * What the first transaction of "create a payment" decided (spec 0006 child 0002):
 * answer now from stored rows, or call the provider for this attempt.
 */
export type CreateStep =
	| { kind: 'respond'; payment: Payment; attempt: PaymentAttempt }
	| { kind: 'call'; payment: Payment; attempt: PaymentAttempt; invoice: Invoice }
