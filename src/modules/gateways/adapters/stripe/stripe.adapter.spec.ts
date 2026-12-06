import { StripeAdapter } from './stripe.adapter.js'

const create = vi.hoisted(() => vi.fn())

vi.mock('stripe', () => ({
	default: class {
		checkout = { sessions: { create } }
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
	beforeEach(() => create.mockReset())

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
})
