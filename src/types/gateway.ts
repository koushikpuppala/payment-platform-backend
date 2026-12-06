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

/** The same seam for every provider (Stripe now, Razorpay and Cashfree later). Only adapters import an SDK. */
export type GatewayAdapter = {
	readonly gateway: Gateway
	createCheckout(input: CreateCheckoutInput, signal?: AbortSignal): Promise<CheckoutSession>
}

/** Why a provider call failed, in the words we store as `failure_code`. */
export type GatewayFailureCode = 'timeout' | 'provider_error'
