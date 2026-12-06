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

/** What an adapter needs to look an attempt up. */
export type FetchStatusInput = {
	attemptId: string
	providerReference: string
}

/** What the provider says now. `pending` means still open and unpaid. */
export type ProviderStatus = {
	kind: 'paid' | 'pending' | 'expired' | 'failed'
	/** What was actually paid, in minor units. Null when the provider does not say. */
	amountMinor: bigint | null
	currency: Currency | null
}

/** The same seam for every provider (Stripe now, Razorpay and Cashfree later). Only adapters import an SDK. */
export type GatewayAdapter = {
	readonly gateway: Gateway
	createCheckout(input: CreateCheckoutInput, signal?: AbortSignal): Promise<CheckoutSession>
	/** Asks the provider what really happened to an attempt (spec 0008 E-AC-1). Used by reconcile, never by the webhook. */
	fetchStatus(input: FetchStatusInput, signal?: AbortSignal): Promise<ProviderStatus>
	/** Checks the signature on the exact bytes received. Returns null for a missing, wrong or stale signature. */
	verifyWebhook(rawBody: Buffer, headers: GatewayHeaders): GatewayEvent | null
}

/** Why a provider call failed, in the words we store as `failure_code`. */
export type GatewayFailureCode = 'timeout' | 'provider_error'

/** The pick for a new attempt, and why. All of it is stored on the attempt's routing snapshot. */
export type GatewayChoice = {
	gateway: Gateway
	reason: 'weighted' | 'international_stripe'
	/** The weights of the eligible gateways at the moment of the pick (empty for an international payment). */
	weights: Partial<Record<'stripe' | 'razorpay' | 'cashfree', number>>
	/** The roll in 0 to the total weight that chose it. Null when there was nothing to roll. */
	roll: number | null
}

/** How healthy a gateway looks from its recent calls. */
export type GatewayHealthView = {
	status: 'HEALTHY' | 'DEGRADED' | 'DOWN'
	consecutiveFailures: number
	lastErrorCode: string | null
	lastSuccessAt: string | null
	lastFailureAt: string | null
}
