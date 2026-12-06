import type { Currency, Gateway } from '../generated/prisma/client.js'

/** What an adapter needs to open a hosted checkout page for one attempt. */
export type CreateCheckoutInput = {
	/** Our attempt id. It is also the provider's idempotency key, so a repeat call returns the same session. */
	attemptId: string
	paymentId: string
	invoiceId: string
	invoiceNumber: string
	amountMinor: bigint
	currency: Currency
	/** When the hosted page stops accepting payment, in Unix seconds. */
	expiresAtSeconds: number
	successUrl: string
	cancelUrl: string
}

/** What the provider answered. */
export type CheckoutSession = {
	providerReference: string
	checkoutUrl: string
	/** ISO 8601 UTC, as the provider reports it. */
	expiresAt: string
}

/** The request headers a webhook came with, lower case names. Each adapter reads the ones it needs. */
export type GatewayHeaders = Record<string, string | undefined>

/** What a verified provider event means for us, in words that do not depend on the provider. */
export type GatewayEventKind =
	| 'payment_succeeded'
	| 'payment_pending'
	| 'payment_failed'
	| 'payment_expired'
	| 'ignored'

/** A provider event after its signature was checked. Only adapters build one, so only adapters know the raw shape. */
export type GatewayEvent = {
	/** The deduplication key: the provider's event id, or a hash of the signed bytes when the id is not signed. */
	id: string
	type: string
	createdAt: Date
	kind: GatewayEventKind
	/** Our attempt id, as we put it in the session metadata. */
	attemptId: string | null
	/** The provider's session id, which we saved as `provider_reference`. */
	providerReference: string | null
	amountMinor: bigint | null
	currency: Currency | null
	/** The event as the provider sent it, stored for support. Checkout events carry no card data. */
	payload: unknown
}

/** The same seam for every provider (Stripe now, Razorpay and Cashfree later). Only adapters import an SDK. */
export type GatewayAdapter = {
	readonly gateway: Gateway
	createCheckout(input: CreateCheckoutInput, signal?: AbortSignal): Promise<CheckoutSession>
	/** Checks the signature on the exact bytes received. Returns null for a missing, wrong or stale signature. */
	verifyWebhook(rawBody: Buffer, headers: GatewayHeaders): GatewayEvent | null
}

/** Why a provider call failed, in the words we store as `failure_code`. */
export type GatewayFailureCode = 'timeout' | 'provider_error'

/** The pick for a new attempt, and why. Both are stored on the attempt's routing snapshot. */
export type GatewayChoice = {
	gateway: Gateway
	reason: 'inr_razorpay_enabled' | 'default_stripe'
}
