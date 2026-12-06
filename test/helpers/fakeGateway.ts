import { Gateway } from '../../src/generated/prisma/client.js'
import { CashfreeAdapter } from '../../src/modules/gateways/adapters/cashfree/cashfree.adapter.js'
import { RazorpayAdapter } from '../../src/modules/gateways/adapters/razorpay/razorpay.adapter.js'
import { StripeAdapter } from '../../src/modules/gateways/adapters/stripe/stripe.adapter.js'
import type {
	CheckoutSession,
	CreateCheckoutInput,
	GatewayAdapter,
	GatewayEvent,
	GatewayHeaders,
	FetchStatusInput,
	ProviderStatus,
	CreateRefundInput,
	RefundAnswer,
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

	/** What `fetchStatus` answers, per provider reference. A test sets it; the default is still pending. */
	readonly statuses = new Map<string, ProviderStatus>()
	statusFails = false
	/** What `createRefund` answers. A test sets it; `throw` makes the call fail like a network error. */
	refundAnswer: RefundAnswer | 'throw' = { providerRefundId: 're_test_1', status: 'pending' }
	readonly refundCalls: CreateRefundInput[] = []

	async createRefund(input: CreateRefundInput): Promise<RefundAnswer> {
		this.refundCalls.push(input)

		if (this.refundAnswer === 'throw') throw new Error('provider down')

		return this.refundAnswer
	}

	async fetchStatus(input: FetchStatusInput): Promise<ProviderStatus> {
		if (this.statusFails) throw new Error('provider down')

		return (
			this.statuses.get(input.providerReference) ?? {
				kind: 'pending',
				amountMinor: null,
				currency: null,
			}
		)
	}

	verifyWebhook(rawBody: Buffer, headers: GatewayHeaders): GatewayEvent | null {
		return this.verifier.verifyWebhook(rawBody, headers)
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

/** The secret every Razorpay test webhook is signed with. */
export const TEST_RAZORPAY_SECRET = 'rzp_test_webhook_secret'

/** A stand in for Razorpay: a fake Payment Link on `rzp.io`, the real signature check with a test secret. */
export class FakeRazorpayAdapter extends FakeAdapter {
	private readonly razorpayVerifier = new RazorpayAdapter(
		'rzp_test_key',
		'rzp_secret',
		TEST_RAZORPAY_SECRET,
	)

	override verifyWebhook(rawBody: Buffer, headers: GatewayHeaders): GatewayEvent | null {
		return this.razorpayVerifier.verifyWebhook(rawBody, headers)
	}

	override async createCheckout(input: CreateCheckoutInput): Promise<CheckoutSession> {
		const session = await super.createCheckout(input)

		return {
			providerReference: session.providerReference.replace('cs_test_', 'plink_'),
			checkoutUrl: `https://rzp.io/i/${input.attemptId.slice(0, 8)}`,
			expiresAt: session.expiresAt,
		}
	}
}

/** The secret every Cashfree test webhook is signed with. */
export const TEST_CASHFREE_SECRET = 'cf_test_matrix_secret'

/** A stand in for Cashfree: a fake link on `payments-test.cashfree.com`, the real signature check with a test secret. */
export class FakeCashfreeAdapter extends FakeAdapter {
	private readonly cashfreeVerifier = new CashfreeAdapter('cf_id', TEST_CASHFREE_SECRET)

	override verifyWebhook(rawBody: Buffer, headers: GatewayHeaders): GatewayEvent | null {
		return this.cashfreeVerifier.verifyWebhook(rawBody, headers)
	}

	override async createCheckout(input: CreateCheckoutInput): Promise<CheckoutSession> {
		const session = await super.createCheckout(input)

		return {
			providerReference: input.attemptId,
			checkoutUrl: `https://payments-test.cashfree.com/links/${input.attemptId.slice(0, 8)}`,
			expiresAt: session.expiresAt,
		}
	}
}

/** What `createApp({ gateways })` takes: a fake for Stripe, and optionally one each for Razorpay and Cashfree. */
export const fakeRegistry = (
	stripe: FakeAdapter,
	razorpay?: FakeRazorpayAdapter,
	cashfree?: FakeCashfreeAdapter,
) => ({
	has: (gateway: Gateway) =>
		gateway === Gateway.STRIPE ||
		(gateway === Gateway.RAZORPAY && razorpay !== undefined) ||
		(gateway === Gateway.CASHFREE && cashfree !== undefined),
	get: (gateway: Gateway) =>
		gateway === Gateway.RAZORPAY && razorpay
			? razorpay
			: gateway === Gateway.CASHFREE && cashfree
				? cashfree
				: stripe,
})
