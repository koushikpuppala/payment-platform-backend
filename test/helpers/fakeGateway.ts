import { Gateway } from '../../src/generated/prisma/client.js'
import { StripeAdapter } from '../../src/modules/gateways/adapters/stripe/stripe.adapter.js'
import type {
	CheckoutSession,
	CreateCheckoutInput,
	GatewayAdapter,
	GatewayEvent,
} from '../../src/types/gateway.js'

/** The webhook secret every test signs with. */
export const TEST_WEBHOOK_SECRET = 'whsec_test_secret'

export type FakeMode = 'ok' | 'hang' | 'refuse'

/**
 * A stand in for a payment provider (spec 0006 child 0002, AC-9). It records every call, answers with a
 * hosted page address on `checkout.stripe.com`, and can hang or refuse on demand. No test calls Stripe.
 * Like Stripe, it returns the same session for a repeated idempotency key.
 */
export class FakeAdapter implements GatewayAdapter {
	readonly gateway = Gateway.STRIPE
	mode: FakeMode = 'ok'
	readonly calls: CreateCheckoutInput[] = []
	private readonly sessions = new Map<string, CheckoutSession>()
	// Webhook checks run the real Stripe signature code with a test secret: only the checkout call is faked.
	private readonly verifier = new StripeAdapter('sk_test_unused', 1000, TEST_WEBHOOK_SECRET)

	verifyWebhook(rawBody: Buffer, signature: string | undefined): GatewayEvent | null {
		return this.verifier.verifyWebhook(rawBody, signature)
	}

	async createCheckout(input: CreateCheckoutInput): Promise<CheckoutSession> {
		this.calls.push(input)

		if (this.mode === 'hang') return new Promise<CheckoutSession>(() => {})

		if (this.mode === 'refuse') throw new Error('card_error: raw provider detail')

		const known = this.sessions.get(input.attemptId)

		if (known) return known

		const session = {
			providerReference: `cs_test_${input.attemptId.slice(0, 8)}${this.sessions.size}`,
			checkoutUrl: `https://checkout.stripe.com/c/pay/${input.attemptId}`,
			expiresAt: new Date(input.expiresAtSeconds * 1000).toISOString(),
		}

		this.sessions.set(input.attemptId, session)

		return session
	}
}

/** What `createApp({ gateways })` takes: one fake adapter for Stripe. */
export const fakeRegistry = (adapter: FakeAdapter) => ({
	has: (gateway: Gateway) => gateway === Gateway.STRIPE,
	get: () => adapter,
})
