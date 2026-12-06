import Stripe from 'stripe'
import { Gateway } from '../../../../generated/prisma/client.js'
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
} from '../../../../types/gateway.js'
import { GatewayFailure } from '../../gatewayFailure.js'
import { toGatewayEvent } from './stripeEvent.js'

/**
 * Stripe Checkout Sessions on Stripe's hosted page (spec 0006 child 0002, AC-5). This folder is the only
 * place the `stripe` SDK may be imported (Biome `noRestrictedImports`). The secret key stays in memory here.
 */
export class StripeAdapter implements GatewayAdapter {
	readonly gateway = Gateway.STRIPE
	private readonly client: Stripe

	constructor(
		secretKey: string,
		timeoutMs: number,
		private readonly webhookSecret?: string,
	) {
		// The SDK retries on its own by default. We want one attempt, so a retry cannot hide inside the time
		// limit. The SDK's own timeout sits just after ours: `callProvider` is the hard limit, this frees the socket.
		this.client = new Stripe(secretKey, { maxNetworkRetries: 0, timeout: timeoutMs + 1000 })
	}

	async createCheckout(input: CreateCheckoutInput): Promise<CheckoutSession> {
		const session = await this.client.checkout.sessions.create(
			{
				mode: 'payment',
				client_reference_id: input.attemptId,
				line_items: [
					{
						quantity: 1,
						price_data: {
							currency: input.currency.toLowerCase(),
							unit_amount: Number(input.amountMinor),
							product_data: { name: `Invoice ${input.invoiceNumber}` },
						},
					},
				],
				metadata: {
					payment_id: input.paymentId,
					attempt_id: input.attemptId,
					invoice_id: input.invoiceId,
				},
				expires_at: input.expiresAtSeconds,
				success_url: input.successUrl,
				cancel_url: input.cancelUrl,
			},
			{ idempotencyKey: input.attemptId },
		)

		if (!session.url)
			throw new GatewayFailure('provider_error', 'The payment provider returned no checkout page.')

		return {
			providerReference: session.id,
			checkoutUrl: session.url,
			expiresAt: new Date(session.expires_at * 1000).toISOString(),
		}
	}

	/**
	 * Refunds part of a paid Checkout Session through its payment intent. Our refund id is Stripe's idempotency key and is
	 * kept in the metadata, so the refund event can find our row. A request Stripe refuses (a bad amount, an already
	 * refunded charge) is `failed`; a network or server error throws, so the outbox tries again.
	 */
	async createRefund(input: CreateRefundInput): Promise<RefundAnswer> {
		const session = await this.client.checkout.sessions.retrieve(input.providerReference)
		const intent =
			typeof session.payment_intent === 'string'
				? session.payment_intent
				: session.payment_intent?.id

		if (!intent) return { providerRefundId: null, status: 'failed', failureCode: 'no_payment' }

		try {
			// Stripe keeps an idempotency key for 24 hours only, and a requeued job can be older. Look first.
			const existing = (
				await this.client.refunds.list({ payment_intent: intent, limit: 100 })
			).data.find(row => row.metadata?.refund_id === input.refundId)
			const refund =
				existing ??
				(await this.client.refunds.create(
					{
						payment_intent: intent,
						amount: Number(input.amountMinor),
						metadata: { refund_id: input.refundId },
					},
					{ idempotencyKey: `refund-${input.refundId}` },
				))

			return {
				providerRefundId: refund.id,
				status:
					refund.status === 'succeeded'
						? 'succeeded'
						: refund.status === 'failed' || refund.status === 'canceled'
							? 'failed'
							: 'pending',
				failureCode: refund.failure_reason ?? undefined,
			}
		} catch (error) {
			if (error instanceof Stripe.errors.StripeInvalidRequestError)
				return {
					providerRefundId: null,
					status: 'failed',
					failureCode: error.code ?? 'refund_refused',
				}

			throw error
		}
	}

	/** The Checkout Session as Stripe sees it now. */
	async fetchStatus(input: FetchStatusInput): Promise<ProviderStatus> {
		const session = await this.client.checkout.sessions.retrieve(input.providerReference)
		const currency = session.currency?.toUpperCase()

		return {
			kind:
				session.payment_status === 'paid'
					? 'paid'
					: session.status === 'expired'
						? 'expired'
						: session.status === 'complete' && session.payment_status === 'unpaid'
							? 'failed' // a delayed payment method that did not go through
							: 'pending',
			amountMinor: typeof session.amount_total === 'number' ? BigInt(session.amount_total) : null,
			currency: currency === 'INR' || currency === 'USD' ? currency : null,
		}
	}

	/**
	 * Checks the `stripe-signature` header against the exact bytes received (Stripe's `constructEvent`, which also
	 * refuses a timestamp more than five minutes old). Anything wrong, or no webhook secret, gives null.
	 */
	verifyWebhook(rawBody: Buffer, headers: GatewayHeaders): GatewayEvent | null {
		const signature = headers['stripe-signature']

		if (!signature || !this.webhookSecret) return null

		try {
			return toGatewayEvent(
				this.client.webhooks.constructEvent(rawBody, signature, this.webhookSecret),
			)
		} catch {
			return null
		}
	}
}
