import { createHmac, timingSafeEqual } from 'node:crypto'
import { fromRupees, toRupeeString } from '../../../../common/utils/rupees.js'
import { Gateway } from '../../../../generated/prisma/client.js'
import type {
	CashfreeAnswer,
	CashfreeLink,
	CashfreeOrder,
	CashfreeRefundAnswer,
	CashfreeReply,
	CashfreeWebhookBody,
} from '../../../../types/cashfree.js'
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
import { toGatewayEvent } from './cashfreeEvent.js'

const API_VERSION = '2023-08-01'
const BASE = {
	sandbox: 'https://sandbox.cashfree.com/pg',
	production: 'https://api.cashfree.com/pg',
} as const
const MAX_SKEW_MS = 5 * 60_000

/**
 * Cashfree Payment Links on Cashfree's hosted page, over `fetch` (spec 0008 A-AC-1 to A-AC-3). Cashfree refuses a link
 * id it has seen, so our attempt id as `link_id` is the idempotency: a repeated create fetches the existing link.
 * The client secret and webhook signing key stay in this object.
 */
export class CashfreeAdapter implements GatewayAdapter {
	readonly gateway = Gateway.CASHFREE

	constructor(
		private readonly clientId: string,
		private readonly clientSecret: string,
		private readonly env: 'sandbox' | 'production' = 'sandbox',
		private readonly now: () => Date = () => new Date(),
	) {}

	async createCheckout(input: CreateCheckoutInput, signal?: AbortSignal): Promise<CheckoutSession> {
		if (input.currency !== 'INR')
			throw new GatewayFailure('provider_error', 'Cashfree takes INR payments only.')

		const created = await this.call('POST', '/links', signal, {
			link_id: input.attemptId,
			link_amount: toRupeeString(input.amountMinor),
			link_currency: 'INR',
			link_purpose: `Invoice ${input.invoiceNumber}`,
			link_partial_payments: false,
			link_expiry_time: new Date(input.expiresAtSeconds * 1000).toISOString(),
			link_notes: {
				payment_id: input.paymentId,
				attempt_id: input.attemptId,
				invoice_id: input.invoiceId,
			},
			link_meta: { return_url: input.successUrl },
		})
		// A repeated create (a crash recovery) is answered with an error that names the id: use the link that exists.
		const link = created.ok ? created.body : await this.existing(input.attemptId, signal)

		if (!link.link_url || !link.link_id)
			throw new GatewayFailure('provider_error', 'The payment provider returned no checkout page.')

		return {
			providerReference: link.link_id,
			checkoutUrl: link.link_url,
			expiresAt: link.link_expiry_time
				? new Date(link.link_expiry_time).toISOString()
				: new Date(input.expiresAtSeconds * 1000).toISOString(),
		}
	}

	/**
	 * Refunds part of the order paid through a link. Our refund id is Cashfree's `refund_id`, which it refuses to take
	 * twice, so a repeat finds the same refund. A 4xx answer is `failed`; anything else throws and is retried.
	 */
	async createRefund(input: CreateRefundInput, signal?: AbortSignal): Promise<RefundAnswer> {
		const orders = await this.callJson<CashfreeOrder[]>(
			'GET',
			`/links/${encodeURIComponent(input.providerReference)}/orders`,
			signal,
		)
		const paid = (Array.isArray(orders.body) ? orders.body : []).find(
			o => o.order_status === 'PAID',
		)

		// A 5xx or a network error says nothing about the order: throw so the outbox retries.
		if (orders.status >= 500 || orders.status === 0)
			throw new GatewayFailure('provider_error', 'The payment provider failed.')

		if (!orders.ok || !paid?.order_id)
			return { providerRefundId: null, status: 'failed', failureCode: 'no_payment' }

		// Cashfree refuses a refund id it has seen. A retry after a timeout therefore looks the refund up first, and
		// again after a refusal, so a refund that went through is never reported as failed and refunded twice.
		const orderPath = `/orders/${encodeURIComponent(paid.order_id)}/refunds`
		const own = `${orderPath}/${encodeURIComponent(input.refundId)}`
		const known = await this.refundAnswer(own, signal)

		if (known) return known

		const answer = await this.callJson<CashfreeRefundAnswer>('POST', orderPath, signal, {
			refund_id: input.refundId,
			refund_amount: toRupeeString(input.amountMinor),
			refund_note: 'Refund',
		})

		if (answer.status >= 500 || answer.status === 0)
			throw new GatewayFailure('provider_error', 'The payment provider failed.')

		if (!answer.ok)
			return (
				(await this.refundAnswer(own, signal)) ?? {
					providerRefundId: null,
					status: 'failed',
					failureCode: 'refund_refused',
				}
			)

		return this.toRefundAnswer(answer.body)
	}

	private toRefundAnswer(body: CashfreeRefundAnswer): RefundAnswer {
		return {
			providerRefundId: body.cf_refund_id !== undefined ? String(body.cf_refund_id) : null,
			status:
				body.refund_status === 'SUCCESS'
					? 'succeeded'
					: body.refund_status === 'CANCELLED'
						? 'failed'
						: 'pending',
		}
	}

	// The refund with this id at Cashfree, or null when there is none (a 404). Any other failure throws, because
	// "could not look" must never be read as "no refund", or a refund that went through would be sent again.
	private async refundAnswer(path: string, signal?: AbortSignal): Promise<RefundAnswer | null> {
		const found = await this.callJson<CashfreeRefundAnswer>('GET', path, signal)

		if (found.ok) return found.body.refund_status ? this.toRefundAnswer(found.body) : null

		if (found.status === 404) return null

		throw new GatewayFailure('provider_error', 'The payment provider failed.')
	}

	/** The link as Cashfree sees it now. */
	async fetchStatus(input: FetchStatusInput, signal?: AbortSignal): Promise<ProviderStatus> {
		const link = await this.fetchLink(input.providerReference, signal)

		return {
			kind:
				link.link_status === 'PAID'
					? 'paid'
					: link.link_status === 'EXPIRED'
						? 'expired'
						: link.link_status === 'CANCELLED'
							? 'failed'
							: 'pending',
			amountMinor: fromRupees(link.link_amount_paid),
			currency: link.link_currency === 'INR' ? 'INR' : null,
		}
	}

	/** The link as Cashfree knows it. */
	async fetchLink(linkId: string, signal?: AbortSignal): Promise<CashfreeLink> {
		const answer = await this.call('GET', `/links/${encodeURIComponent(linkId)}`, signal)

		if (!answer.ok)
			throw new GatewayFailure('provider_error', 'The payment provider refused the request.')

		return answer.body
	}

	/**
	 * `x-webhook-signature` is the base64 HMAC SHA256 of `x-webhook-timestamp` plus the exact body, with the client
	 * secret, compared in constant time. A timestamp more than five minutes from now is refused.
	 */
	verifyWebhook(rawBody: Buffer, headers: GatewayHeaders): GatewayEvent | null {
		const signature = headers['x-webhook-signature']
		const timestamp = headers['x-webhook-timestamp']

		if (!signature || !timestamp || !this.clientSecret) return null

		const sent = Number(timestamp)
		// Cashfree sends milliseconds; a value in seconds is also accepted.
		const sentMs = sent < 1e12 ? sent * 1000 : sent

		if (!Number.isFinite(sentMs) || Math.abs(this.now().getTime() - sentMs) > MAX_SKEW_MS)
			return null

		const expected = createHmac('sha256', this.clientSecret)
			.update(timestamp)
			.update(rawBody)
			.digest()
		const given = Buffer.from(signature, 'base64')

		if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null

		try {
			return toGatewayEvent(rawBody, JSON.parse(rawBody.toString('utf8')) as CashfreeWebhookBody)
		} catch {
			return null
		}
	}

	private async existing(attemptId: string, signal?: AbortSignal): Promise<CashfreeLink> {
		return this.fetchLink(attemptId, signal)
	}

	private async call(
		method: 'GET' | 'POST',
		path: string,
		signal: AbortSignal | undefined,
		body?: object,
	): Promise<CashfreeAnswer> {
		const response = await fetch(`${BASE[this.env]}${path}`, {
			method,
			signal,
			headers: {
				'content-type': 'application/json',
				'x-api-version': API_VERSION,
				'x-client-id': this.clientId,
				'x-client-secret': this.clientSecret,
			},
			body: body ? JSON.stringify(body) : undefined,
		})

		if (!response.ok) return { ok: false }

		return { ok: true, body: (await response.json()) as CashfreeLink }
	}

	// A call that tells a refusal (4xx) from a failure (5xx or no answer) by status, for the refund path.
	private async callJson<T>(
		method: 'GET' | 'POST',
		path: string,
		signal: AbortSignal | undefined,
		body?: object,
	): Promise<CashfreeReply<T>> {
		const response = await fetch(`${BASE[this.env]}${path}`, {
			method,
			signal,
			headers: {
				'content-type': 'application/json',
				'x-api-version': API_VERSION,
				'x-client-id': this.clientId,
				'x-client-secret': this.clientSecret,
			},
			body: body ? JSON.stringify(body) : undefined,
		})

		return {
			ok: response.ok,
			status: response.status,
			body: (await response.json().catch(() => ({}))) as T,
		}
	}
}
