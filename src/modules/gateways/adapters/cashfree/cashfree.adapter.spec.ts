// covers: spec 0008 A-AC-1 to A-AC-3
import { createHmac } from 'node:crypto'
import { CashfreeAdapter } from './cashfree.adapter.js'

const NOW = new Date('2026-12-06T10:00:00.000Z')
const SECRET = 'cf_secret'
const input = {
	attemptId: '0192f4b8-2a31-7c4e-8d55-6f1f1b0a7c10',
	paymentId: '0192f4b8-2a31-7c4e-8d55-6f1f1b0a7c11',
	invoiceId: '0192f4b8-2a31-7c4e-8d55-6f1f1b0a7c12',
	invoiceNumber: 'INV-2026-0001',
	amountMinor: 80_050n,
	currency: 'INR' as const,
	expiresAtSeconds: 1_800_000_000,
	successUrl: 'http://localhost:3000/payments/p',
	cancelUrl: 'http://localhost:3000/invoices/i?payment=cancelled',
}
const adapter = () => new CashfreeAdapter('id', SECRET, 'sandbox', () => NOW)
const reply = (status: number, body: object) => new Response(JSON.stringify(body), { status })

afterEach(() => vi.unstubAllGlobals())

describe('createCheckout', () => {
	it('creates a link from the attempt, with the amount in rupees and the attempt id as the link id', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn().mockResolvedValue(
				reply(200, {
					link_id: input.attemptId,
					link_url: 'https://payments-test.cashfree.com/links/abc',
				}),
			),
		)

		const session = await adapter().createCheckout(input)
		const [url, init] = vi.mocked(fetch).mock.calls[0] as [string, RequestInit]
		const body = JSON.parse(init.body as string)

		expect(url).toBe('https://sandbox.cashfree.com/pg/links')
		expect((init.headers as Record<string, string>)['x-client-secret']).toBe(SECRET)
		expect(body).toMatchObject({
			link_id: input.attemptId,
			link_amount: '800.50',
			link_currency: 'INR',
			link_purpose: 'Invoice INV-2026-0001',
			link_partial_payments: false,
			link_expiry_time: new Date(1_800_000_000 * 1000).toISOString(),
			link_notes: {
				attempt_id: input.attemptId,
				payment_id: input.paymentId,
				invoice_id: input.invoiceId,
			},
			link_meta: { return_url: input.successUrl },
		})
		expect(session).toMatchObject({
			providerReference: input.attemptId,
			checkoutUrl: 'https://payments-test.cashfree.com/links/abc',
		})
	})

	it('uses the link that already exists when Cashfree refuses a repeated id', async () => {
		vi.stubGlobal(
			'fetch',
			vi
				.fn()
				.mockResolvedValueOnce(reply(409, { code: 'link_already_exists' }))
				.mockResolvedValueOnce(
					reply(200, {
						link_id: input.attemptId,
						link_url: 'https://payments-test.cashfree.com/links/old',
					}),
				),
		)

		const session = await adapter().createCheckout(input)

		expect(session.checkoutUrl).toContain('/links/old')
		expect((vi.mocked(fetch).mock.calls[1] as [string])[0]).toContain(`/links/${input.attemptId}`)
	})

	it('refuses a currency other than INR, and a link with no address, with safe errors', async () => {
		await expect(adapter().createCheckout({ ...input, currency: 'USD' })).rejects.toMatchObject({
			code: 'provider_error',
		})

		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(reply(200, { link_id: 'x' })))
		await expect(adapter().createCheckout(input)).rejects.toMatchObject({ code: 'provider_error' })
	})
})

describe('verifyWebhook', () => {
	const body = JSON.stringify({
		type: 'PAYMENT_LINK_EVENT',
		event_time: '2026-12-06T10:00:00Z',
		data: {
			link_id: input.attemptId,
			link_status: 'PAID',
			link_amount: '800.50',
			link_amount_paid: '800.50',
			link_currency: 'INR',
			link_notes: { attempt_id: input.attemptId },
		},
	})
	const signed = (text = body, timestamp = String(NOW.getTime()), secret = SECRET) => ({
		'x-webhook-timestamp': timestamp,
		'x-webhook-signature': createHmac('sha256', secret)
			.update(timestamp)
			.update(text)
			.digest('base64'),
	})

	it('accepts a correct signature and maps a paid link with the amount in paise', () => {
		expect(adapter().verifyWebhook(Buffer.from(body), signed())).toMatchObject({
			kind: 'payment_succeeded',
			attemptId: input.attemptId,
			providerReference: input.attemptId,
			amountMinor: 80_050n,
			currency: 'INR',
		})
	})

	it.each([
		['EXPIRED', 'payment_expired'],
		['CANCELLED', 'payment_failed'],
		['PARTIALLY_PAID', 'ignored'],
	])('maps %s to %s', (status, kind) => {
		const text = JSON.stringify({
			type: 'PAYMENT_LINK_EVENT',
			data: { link_id: 'l', link_status: status },
		})

		expect(adapter().verifyWebhook(Buffer.from(text), signed(text))?.kind).toBe(kind)
	})

	it('maps an expired link that paid nothing, with an amount of 0 paise', () => {
		const text = JSON.stringify({
			type: 'PAYMENT_LINK_EVENT',
			data: {
				link_id: 'l',
				link_status: 'EXPIRED',
				link_amount_paid: '0.00',
				link_currency: 'INR',
				link_notes: { attempt_id: input.attemptId },
			},
		})

		expect(adapter().verifyWebhook(Buffer.from(text), signed(text))).toMatchObject({
			kind: 'payment_expired',
			amountMinor: 0n,
		})
	})

	it('refuses a missing, wrong, tampered, stale or future signature, and fails closed with no secret', () => {
		const buffer = Buffer.from(body)

		expect(adapter().verifyWebhook(buffer, {})).toBeNull()
		expect(adapter().verifyWebhook(buffer, signed(body, undefined, 'other'))).toBeNull()
		expect(adapter().verifyWebhook(Buffer.from(`${body} `), signed())).toBeNull()
		expect(
			adapter().verifyWebhook(buffer, signed(body, String(NOW.getTime() - 10 * 60_000))),
		).toBeNull()
		expect(
			adapter().verifyWebhook(buffer, signed(body, String(NOW.getTime() + 10 * 60_000))),
		).toBeNull()
		expect(
			new CashfreeAdapter('id', '', 'sandbox', () => NOW).verifyWebhook(
				buffer,
				signed(body, undefined, ''),
			),
		).toBeNull()
	})

	it('uses a hash of the signed bytes as the dedupe key', () => {
		const first = adapter().verifyWebhook(Buffer.from(body), signed())
		const second = adapter().verifyWebhook(Buffer.from(body), signed())

		expect(first?.id).toBe(second?.id)
		expect(first?.id).toMatch(/^[0-9a-f]{64}$/)
	})
})

describe('fetchStatus (spec 0008 E-AC-1)', () => {
	it.each([
		['PAID', 'paid'],
		['EXPIRED', 'expired'],
		['CANCELLED', 'failed'],
		['ACTIVE', 'pending'],
	])('maps a %s link to %s, with the amount paid in paise', async (status, kind) => {
		vi.stubGlobal(
			'fetch',
			vi.fn().mockResolvedValue(
				reply(200, {
					link_id: 'l',
					link_status: status,
					link_amount_paid: '800.50',
					link_currency: 'INR',
				}),
			),
		)

		expect(await adapter().fetchStatus({ attemptId: 'a', providerReference: 'l' })).toEqual({
			kind,
			amountMinor: 80_050n,
			currency: 'INR',
		})
	})

	it('fails safely when Cashfree refuses', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(reply(500, {})))

		await expect(
			adapter().fetchStatus({ attemptId: 'a', providerReference: 'l' }),
		).rejects.toMatchObject({
			code: 'provider_error',
		})
	})
})

describe('createRefund retries (spec 0008 F-AC-3)', () => {
	const refundInput = {
		refundId: 'refund-1',
		attemptId: 'attempt-1',
		providerReference: 'link-1',
		amountMinor: 10_000n,
		currency: 'INR' as const,
	}
	// A fresh response each time: a body can be read once.
	const orders = () => reply(200, [{ order_id: 'order-1', order_status: 'PAID' }])

	it('returns a refund Cashfree already made for this id and posts nothing', async () => {
		vi.stubGlobal(
			'fetch',
			vi
				.fn()
				.mockImplementationOnce(async () => orders())
				.mockResolvedValueOnce(reply(200, { cf_refund_id: 55, refund_status: 'SUCCESS' })),
		)

		expect(await adapter().createRefund(refundInput)).toEqual({
			providerRefundId: '55',
			status: 'succeeded',
		})
		expect(
			vi.mocked(fetch).mock.calls.every(([, init]) => (init as RequestInit).method === 'GET'),
		).toBe(true)
	})

	it('does not call a repeated refund failed: after a refusal it looks the refund up', async () => {
		vi.stubGlobal(
			'fetch',
			vi
				.fn()
				.mockImplementationOnce(async () => orders())
				.mockResolvedValueOnce(reply(404, {}))
				.mockResolvedValueOnce(reply(409, { code: 'refund_id_already_exists' }))
				.mockResolvedValueOnce(reply(200, { cf_refund_id: 56, refund_status: 'PENDING' })),
		)

		expect(await adapter().createRefund(refundInput)).toEqual({
			providerRefundId: '56',
			status: 'pending',
		})
	})

	it('is failed only when the refund really does not exist', async () => {
		vi.stubGlobal(
			'fetch',
			vi
				.fn()
				.mockImplementationOnce(async () => orders())
				.mockResolvedValueOnce(reply(404, {}))
				.mockResolvedValueOnce(reply(400, { code: 'refund_amount_too_high' }))
				.mockResolvedValueOnce(reply(404, {})),
		)

		expect(await adapter().createRefund(refundInput)).toMatchObject({
			status: 'failed',
			failureCode: 'refund_refused',
		})
	})

	it('throws, so the outbox retries, when the lookup after a refusal fails with a 5xx', async () => {
		vi.stubGlobal(
			'fetch',
			vi
				.fn()
				.mockImplementationOnce(async () => orders())
				.mockResolvedValueOnce(reply(404, {}))
				.mockResolvedValueOnce(reply(409, { code: 'refund_id_already_exists' }))
				.mockResolvedValueOnce(reply(503, {})),
		)

		await expect(adapter().createRefund(refundInput)).rejects.toMatchObject({
			code: 'provider_error',
		})
	})

	it('throws, and posts nothing, when the first lookup fails with a 5xx', async () => {
		vi.stubGlobal(
			'fetch',
			vi
				.fn()
				.mockImplementationOnce(async () => orders())
				.mockResolvedValueOnce(reply(502, {})),
		)

		await expect(adapter().createRefund(refundInput)).rejects.toMatchObject({
			code: 'provider_error',
		})
		expect(
			vi.mocked(fetch).mock.calls.every(([, init]) => (init as RequestInit).method === 'GET'),
		).toBe(true)
	})

	it('throws when the orders lookup fails with a 5xx instead of calling it no_payment', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(reply(500, {})))

		await expect(adapter().createRefund(refundInput)).rejects.toMatchObject({
			code: 'provider_error',
		})
	})
})
