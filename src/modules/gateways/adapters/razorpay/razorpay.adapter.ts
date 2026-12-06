import { createHmac, timingSafeEqual } from 'node:crypto'
import Razorpay from 'razorpay'
import { Gateway } from '../../../../generated/prisma/client.js'
import type {
	CheckoutSession,
	CreateCheckoutInput,
	GatewayAdapter,
	GatewayEvent,
	GatewayHeaders,
	FetchStatusInput,
	ProviderStatus,
} from '../../../../types/gateway.js'
import type { RazorpayWebhookBody } from '../../../../types/razorpay.js'
import { GatewayFailure } from '../../gatewayFailure.js'
import { toGatewayEvent } from './razorpayEvent.js'

/**
 * Razorpay Payment Links on Razorpay's hosted page (spec 0007 child 0004). This folder is the only place the
 * `razorpay` package may be imported. Payment Links have no idempotency header, so a link is looked up by our attempt
 * id before one is created, and the same attempt never gets two links.
 */
export class RazorpayAdapter implements GatewayAdapter {
	readonly gateway = Gateway.RAZORPAY
	private readonly client: Razorpay

	constructor(
		keyId: string,
		keySecret: string,
		private readonly webhookSecret?: string,
	) {
		this.client = new Razorpay({ key_id: keyId, key_secret: keySecret })
	}

	async createCheckout(input: CreateCheckoutInput): Promise<CheckoutSession> {
		if (input.currency !== 'INR')
			throw new GatewayFailure('provider_error', 'Razorpay takes INR payments only.')

		const existing = await this.findLink(input.attemptId)
		const link =
			existing ??
			(await this.client.paymentLink.create({
				amount: Number(input.amountMinor),
				currency: input.currency,
				accept_partial: false,
				reference_id: input.attemptId,
				description: `Invoice ${input.invoiceNumber}`,
				expire_by: input.expiresAtSeconds,
				callback_url: input.successUrl,
				callback_method: 'get',
				notes: {
					payment_id: input.paymentId,
					attempt_id: input.attemptId,
					invoice_id: input.invoiceId,
				},
				// Razorpay's types ask for a customer object. Ours is empty: no personal data goes to the provider.
				customer: {},
			}))

		if (!link.short_url)
			throw new GatewayFailure('provider_error', 'The payment provider returned no checkout page.')

		return {
			providerReference: link.id,
			checkoutUrl: link.short_url,
			expiresAt: new Date((link.expire_by ?? input.expiresAtSeconds) * 1000).toISOString(),
		}
	}

	/** The Payment Link as Razorpay sees it now. `amountMinor` is what was paid, so a part payment fails the shared check. */
	async fetchStatus(input: FetchStatusInput): Promise<ProviderStatus> {
		const link = await this.client.paymentLink.fetch(input.providerReference)

		return {
			kind:
				link.status === 'paid'
					? 'paid'
					: link.status === 'expired'
						? 'expired'
						: link.status === 'cancelled'
							? 'failed'
							: 'pending',
			amountMinor: typeof link.amount_paid === 'number' ? BigInt(link.amount_paid) : null,
			currency: link.currency === 'INR' ? 'INR' : null,
		}
	}

	/**
	 * The hex HMAC SHA256 of the exact bytes, compared in constant time. With no webhook secret set it fails closed:
	 * every request is invalid, never a check against an empty key.
	 */
	verifyWebhook(rawBody: Buffer, headers: GatewayHeaders): GatewayEvent | null {
		const signature = headers['x-razorpay-signature']

		if (!signature || !this.webhookSecret) return null

		const expected = createHmac('sha256', this.webhookSecret).update(rawBody).digest()
		const given = Buffer.from(signature, 'hex')

		if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null

		try {
			return toGatewayEvent(rawBody, JSON.parse(rawBody.toString('utf8')) as RazorpayWebhookBody)
		} catch {
			return null
		}
	}

	// A link made for this attempt before, if any. The list is filtered again here, so a Razorpay that ignores the
	// `reference_id` query can never hand back somebody else's link.
	private async findLink(attemptId: string) {
		const found = await this.client.paymentLink.all({
			reference_id: attemptId,
		} as Parameters<Razorpay['paymentLink']['all']>[0])

		return found.payment_links?.find(link => link.reference_id === attemptId) ?? null
	}
}
