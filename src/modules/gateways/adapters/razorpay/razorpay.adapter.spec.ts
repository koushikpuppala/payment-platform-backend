// covers: spec 0007 child 0004 AC-1, AC-2, AC-4, AC-6
import { createHmac } from 'node:crypto'
import { RazorpayAdapter } from './razorpay.adapter.js'

const sdk = vi.hoisted(() => ({
	create: vi.fn(),
	all: vi.fn(),
	fetch: vi.fn(),
	refund: vi.fn(),
	listRefunds: vi.fn(),
}))

vi.mock('razorpay', () => ({
	default: class {
		paymentLink = { create: sdk.create, all: sdk.all, fetch: sdk.fetch }
		payments = { refund: sdk.refund, fetchMultipleRefund: sdk.listRefunds }
	},
}))

const SECRET = 'whsec_rzp'
const input = {
	attemptId: '0192f4b8-2a31-7c4e-8d55-6f1f1b0a7c10',
	paymentId: '0192f4b8-2a31-7c4e-8d55-6f1f1b0a7c11',
	invoiceId: '0192f4b8-2a31-7c4e-8d55-6f1f1b0a7c12',
	invoiceNumber: 'INV-2026-0001',
	amountMinor: 80_000n,
	currency: 'INR' as const,
	expiresAtSeconds: 1_800_000_000,
	successUrl: 'http://localhost:3000/payments/p',
	cancelUrl: 'http://localhost:3000/invoices/i?payment=cancelled',
}
const sign = (body: string, secret = SECRET) =>
	createHmac('sha256', secret).update(body).digest('hex')
const paid = (extra: object = {}) =>
	JSON.stringify({
		event: 'payment_link.paid',
		created_at: 1_800_000_000,
		payload: {
			payment_link: {
				entity: {
					id: 'plink_1',
					status: 'paid',
					amount: 80_000,
					amount_paid: 80_000,
					currency: 'INR',
					notes: { attempt_id: input.attemptId },
					...extra,
				},
			},
		},
	})

beforeEach(() => {
	sdk.create.mockReset()
	sdk.all.mockReset().mockResolvedValue({ payment_links: [] })
})

describe('createCheckout', () => {
	it('creates a link built from the attempt', async () => {
		sdk.create.mockResolvedValue({
			id: 'plink_1',
			short_url: 'https://rzp.io/i/abc',
			expire_by: 1_800_000_000,
		})

		const session = await new RazorpayAdapter('k', 's', SECRET).createCheckout(input)

		expect(sdk.create).toHaveBeenCalledWith(
			expect.objectContaining({
				amount: 80_000,
				currency: 'INR',
				accept_partial: false,
				reference_id: input.attemptId,
				description: 'Invoice INV-2026-0001',
				expire_by: 1_800_000_000,
				callback_url: input.successUrl,
				callback_method: 'get',
				notes: {
					payment_id: input.paymentId,
					attempt_id: input.attemptId,
					invoice_id: input.invoiceId,
				},
			}),
		)
		expect(session).toEqual({
			providerReference: 'plink_1',
			checkoutUrl: 'https://rzp.io/i/abc',
			expiresAt: new Date(1_800_000_000 * 1000).toISOString(),
		})
	})

	it('returns the link that already exists for the attempt and creates no second one', async () => {
		sdk.all.mockResolvedValue({
			payment_links: [
				{ id: 'plink_other', reference_id: 'someone-else', short_url: 'https://rzp.io/i/x' },
				{ id: 'plink_mine', reference_id: input.attemptId, short_url: 'https://rzp.io/i/mine' },
			],
		})

		const session = await new RazorpayAdapter('k', 's', SECRET).createCheckout(input)

		expect(session.providerReference).toBe('plink_mine')
		expect(sdk.create).not.toHaveBeenCalled()
	})

	it('refuses a currency other than INR, and a link with no address', async () => {
		const adapter = new RazorpayAdapter('k', 's', SECRET)

		await expect(adapter.createCheckout({ ...input, currency: 'USD' })).rejects.toMatchObject({
			code: 'provider_error',
		})

		sdk.create.mockResolvedValue({ id: 'plink_1' })
		await expect(adapter.createCheckout(input)).rejects.toMatchObject({ code: 'provider_error' })
	})
})

describe('verifyWebhook', () => {
	const adapter = new RazorpayAdapter('k', 's', SECRET)
	const check = (body: string, signature?: string) =>
		adapter.verifyWebhook(Buffer.from(body), { 'x-razorpay-signature': signature })

	it('accepts a correct signature and maps a paid link to a success with the amount paid', () => {
		const body = paid()
		const event = check(body, sign(body))

		expect(event).toMatchObject({
			kind: 'payment_succeeded',
			attemptId: input.attemptId,
			providerReference: 'plink_1',
			amountMinor: 80_000n,
			currency: 'INR',
		})
	})

	it('uses a hash of the signed bytes as the dedupe key, the same for the same bytes', () => {
		const body = paid()

		expect(check(body, sign(body))?.id).toBe(check(body, sign(body))?.id)
		expect(check(body, sign(body))?.id).toMatch(/^[0-9a-f]{64}$/)
	})

	it('reports the amount actually paid, so a part payment is caught by the shared check', () => {
		const body = paid({ amount_paid: 10_000 })

		expect(check(body, sign(body))?.amountMinor).toBe(10_000n)
	})

	it.each([
		['payment_link.expired', 'payment_expired'],
		['payment_link.cancelled', 'payment_failed'],
		['payment_link.partially_paid', 'ignored'],
		['order.paid', 'ignored'],
	])('maps %s to %s', (name, kind) => {
		const body = JSON.stringify({
			event: name,
			payload: { payment_link: { entity: { id: 'plink_1' } } },
		})

		expect(check(body, sign(body))?.kind).toBe(kind)
	})

	it('refuses a missing, wrong, short, tampered or non hex signature', () => {
		const body = paid()

		expect(check(body)).toBeNull()
		expect(check(body, sign(body, 'another secret'))).toBeNull()
		expect(check(body, sign(body).slice(0, 10))).toBeNull()
		expect(check(`${body} `, sign(body))).toBeNull()
		expect(check(body, 'not hex at all')).toBeNull()
	})

	it('fails closed when no webhook secret is set', () => {
		const body = paid()

		expect(
			new RazorpayAdapter('k', 's').verifyWebhook(Buffer.from(body), {
				'x-razorpay-signature': sign(body, ''),
			}),
		).toBeNull()
	})
})

describe('fetchStatus (spec 0008 E-AC-1)', () => {
	it.each([
		['paid', 'paid'],
		['expired', 'expired'],
		['cancelled', 'failed'],
		['created', 'pending'],
		['partially_paid', 'pending'],
	])('maps a %s link to %s, with the amount paid in paise', async (status, kind) => {
		sdk.fetch.mockResolvedValue({ id: 'plink_1', status, amount_paid: 80_000, currency: 'INR' })

		expect(
			await new RazorpayAdapter('k', 's', SECRET).fetchStatus({
				attemptId: 'a',
				providerReference: 'plink_1',
			}),
		).toEqual({ kind, amountMinor: 80_000n, currency: 'INR' })
	})
})

describe('createRefund retries (spec 0008 F-AC-3)', () => {
	const refundInput = {
		refundId: 'refund-1',
		attemptId: 'attempt-1',
		providerReference: 'plink_1',
		amountMinor: 10_000n,
		currency: 'INR' as const,
	}

	beforeEach(() => {
		sdk.refund.mockReset()
		sdk.listRefunds.mockReset().mockResolvedValue({ items: [] })
		sdk.fetch.mockResolvedValue({ id: 'plink_1', payments: [{ payment_id: 'pay_1' }] })
	})

	it('creates a refund with our id in the notes when none exists', async () => {
		sdk.refund.mockResolvedValue({ id: 'rfnd_1', status: 'pending' })

		expect(await new RazorpayAdapter('k', 's', SECRET).createRefund(refundInput)).toEqual({
			providerRefundId: 'rfnd_1',
			status: 'pending',
		})
		expect(sdk.refund).toHaveBeenCalledWith(
			'pay_1',
			expect.objectContaining({ amount: 10_000, notes: { refund_id: 'refund-1' } }),
		)
	})

	it('refunds the captured payment of the link, not a failed try listed first', async () => {
		sdk.fetch.mockResolvedValue({
			id: 'plink_1',
			payments: [
				{ payment_id: 'pay_failed', status: 'failed' },
				{ payment_id: 'pay_ok', status: 'captured' },
			],
		})
		sdk.refund.mockResolvedValue({ id: 'rfnd_1', status: 'pending' })

		await new RazorpayAdapter('k', 's', SECRET).createRefund(refundInput)

		expect(sdk.refund).toHaveBeenCalledWith('pay_ok', expect.anything())
	})

	it('is failed with no_payment when no payment of the link was captured', async () => {
		sdk.fetch.mockResolvedValue({
			id: 'plink_1',
			payments: [{ payment_id: 'pay_failed', status: 'failed' }],
		})

		expect(await new RazorpayAdapter('k', 's', SECRET).createRefund(refundInput)).toEqual({
			providerRefundId: null,
			status: 'failed',
			failureCode: 'no_payment',
		})
		expect(sdk.refund).not.toHaveBeenCalled()
	})

	it('returns the refund Razorpay already made for this id and creates no second one', async () => {
		sdk.listRefunds.mockResolvedValue({
			items: [
				{ id: 'rfnd_other', notes: { refund_id: 'someone-else' } },
				{ id: 'rfnd_mine', status: 'processed', notes: { refund_id: 'refund-1' } },
			],
		})

		expect(await new RazorpayAdapter('k', 's', SECRET).createRefund(refundInput)).toEqual({
			providerRefundId: 'rfnd_mine',
			status: 'succeeded',
		})
		expect(sdk.refund).not.toHaveBeenCalled()
	})

	it('reads up to 100 refunds, not the default page of 10', async () => {
		sdk.refund.mockResolvedValue({ id: 'rfnd_1', status: 'pending' })

		await new RazorpayAdapter('k', 's', SECRET).createRefund(refundInput)

		expect(sdk.listRefunds).toHaveBeenCalledWith('pay_1', { count: 100 })
	})

	it('looks again after a refusal and returns a refund that appeared meanwhile', async () => {
		sdk.listRefunds.mockResolvedValueOnce({ items: [] }).mockResolvedValueOnce({
			items: [{ id: 'rfnd_late', status: 'pending', notes: { refund_id: 'refund-1' } }],
		})
		sdk.refund.mockRejectedValue({ statusCode: 400 })

		expect(await new RazorpayAdapter('k', 's', SECRET).createRefund(refundInput)).toEqual({
			providerRefundId: 'rfnd_late',
			status: 'pending',
		})
	})

	it('is failed only when the refusal stands after the second lookup', async () => {
		sdk.refund.mockRejectedValue({ statusCode: 400 })

		expect(await new RazorpayAdapter('k', 's', SECRET).createRefund(refundInput)).toMatchObject({
			status: 'failed',
			failureCode: 'refund_refused',
		})
	})
})
