import { StripeAdapter } from './stripe.adapter.js'

const create = vi.hoisted(() => vi.fn())
const retrieve = vi.hoisted(() => vi.fn())
const refundCreate = vi.hoisted(() => vi.fn())
const refundList = vi.hoisted(() => vi.fn())

vi.mock('stripe', () => ({
	default: class {
		checkout = { sessions: { create, retrieve } }
		refunds = { create: refundCreate, list: refundList }
	},
}))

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

describe('StripeAdapter', () => {
	beforeEach(() => {
		create.mockReset()
		retrieve.mockReset()
		refundCreate.mockReset()
		refundList.mockReset()
	})

	it('opens a payment mode session built from the attempt (AC-5)', async () => {
		create.mockResolvedValue({
			id: 'cs_test_1',
			url: 'https://checkout.stripe.com/c/pay/cs_test_1',
			expires_at: 1_800_000_000,
		})

		const session = await new StripeAdapter('sk_test_x', 1000).createCheckout(input)

		expect(create).toHaveBeenCalledWith(
			{
				mode: 'payment',
				client_reference_id: input.attemptId,
				line_items: [
					{
						quantity: 1,
						price_data: {
							currency: 'inr',
							unit_amount: 80_000,
							product_data: { name: 'Invoice INV-2026-0001' },
						},
					},
				],
				metadata: {
					payment_id: input.paymentId,
					attempt_id: input.attemptId,
					invoice_id: input.invoiceId,
				},
				expires_at: 1_800_000_000,
				success_url: input.successUrl,
				cancel_url: input.cancelUrl,
			},
			{ idempotencyKey: input.attemptId },
		)
		expect(session).toEqual({
			providerReference: 'cs_test_1',
			checkoutUrl: 'https://checkout.stripe.com/c/pay/cs_test_1',
			expiresAt: new Date(1_800_000_000 * 1000).toISOString(),
		})
	})

	it('refuses a session that came back without a page address', async () => {
		create.mockResolvedValue({ id: 'cs_test_2', url: null, expires_at: 1 })

		await expect(new StripeAdapter('sk_test_x', 1000).createCheckout(input)).rejects.toMatchObject({
			code: 'provider_error',
		})
	})

	describe('createRefund', () => {
		const refundInput = {
			refundId: 'r-1',
			attemptId: 'attempt-1',
			providerReference: 'cs_test_1',
			amountMinor: 5_000n,
			currency: 'INR' as const,
		}

		beforeEach(() => retrieve.mockResolvedValue({ payment_intent: 'pi_1' }))

		it('reuses a refund Stripe already made for our refund id, even past the key window', async () => {
			refundList.mockResolvedValue({
				data: [
					{ id: 're_other', status: 'succeeded', metadata: { refund_id: 'r-9' } },
					{ id: 're_1', status: 'succeeded', metadata: { refund_id: 'r-1' } },
				],
			})

			expect(await new StripeAdapter('sk_test_x', 1000).createRefund(refundInput)).toMatchObject({
				providerRefundId: 're_1',
				status: 'succeeded',
			})
			expect(refundCreate).not.toHaveBeenCalled()
		})

		it('creates the refund when none matches', async () => {
			refundList.mockResolvedValue({ data: [] })
			refundCreate.mockResolvedValue({ id: 're_2', status: 'pending' })

			expect(await new StripeAdapter('sk_test_x', 1000).createRefund(refundInput)).toMatchObject({
				providerRefundId: 're_2',
				status: 'pending',
			})
			expect(refundCreate).toHaveBeenCalledOnce()
		})

		it('throws when the lookup fails, so the outbox tries again and never creates blind', async () => {
			refundList.mockRejectedValue(new Error('network'))

			await expect(new StripeAdapter('sk_test_x', 1000).createRefund(refundInput)).rejects.toThrow()
			expect(refundCreate).not.toHaveBeenCalled()
		})
	})
})
