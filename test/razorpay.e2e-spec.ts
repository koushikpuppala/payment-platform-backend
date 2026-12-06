import { createHmac } from 'node:crypto'
import type { INestApplication } from '@nestjs/common'
import request from 'supertest'
import { DatabaseService } from '../src/database/database.service.js'
import {
	AttemptStatus,
	Currency,
	InvoiceStatus,
	PaymentStatus,
} from '../src/generated/prisma/client.js'
import { createApp } from './app.js'
import { useEnv } from './env.js'
import { assertCountersConsistent } from './helpers/assertCountersConsistent.js'
import {
	FakeAdapter,
	FakeRazorpayAdapter,
	fakeRegistry,
	TEST_RAZORPAY_SECRET,
} from './helpers/fakeGateway.js'
import { createSession, type TestSession, withBearer } from './helpers/signIn.js'
import { resetDatabase } from './resetDatabase.js'

let keyCount = 0
const nextKey = () => {
	keyCount += 1

	return `rzp-key-${keyCount.toString().padStart(6, '0')}`
}
const sign = (body: string, secret = TEST_RAZORPAY_SECRET) =>
	createHmac('sha256', secret).update(body).digest('hex')

describe('Razorpay gateway (e2e)', () => {
	const settings = useEnv()
	const stripe = new FakeAdapter()
	const razorpay = new FakeRazorpayAdapter()
	let app: INestApplication
	let db: DatabaseService
	let asha: TestSession
	let branchId: string
	let customerId: string

	const makeInvoice = async (number: string, currency: Currency = Currency.INR) =>
		(
			await db.invoice.create({
				data: {
					number,
					customerId,
					branchId,
					currency,
					totalMinor: 80_000n,
					status: InvoiceStatus.OPEN,
					issuedAt: new Date('2026-11-01T00:00:00Z'),
				},
			})
		).id
	const pay = (invoiceId: string) =>
		withBearer(app, asha.accessToken)
			.post('/api/v1/payments')
			.set('Idempotency-Key', nextKey())
			.send({ invoiceId })
	// Razorpay on means Stripe off for INR, so the weighted pick is certain.
	const enable = async (on: boolean) => {
		await db.gatewayConfig.update({
			where: { gateway: 'RAZORPAY' },
			data: on ? { enabled: true, weight: 50 } : { enabled: false, weight: 0 },
		})
		await db.gatewayConfig.update({
			where: { gateway: 'STRIPE' },
			data: on ? { enabled: false, weight: 0 } : { enabled: true, weight: 100 },
		})
	}
	const hook = (body: string, signature?: string) => {
		const call = request(app.getHttpServer())
			.post('/api/v1/webhooks/razorpay')
			.set('content-type', 'application/json')

		return (signature ? call.set('x-razorpay-signature', signature) : call).send(body)
	}
	const paidBody = (attempt: { id: string; providerReference: string | null }, extra = {}) =>
		JSON.stringify({
			event: 'payment_link.paid',
			created_at: 1_800_000_000,
			payload: {
				payment_link: {
					entity: {
						id: attempt.providerReference,
						status: 'paid',
						amount: 80_000,
						amount_paid: 80_000,
						currency: 'INR',
						notes: { attempt_id: attempt.id },
						...extra,
					},
				},
			},
		})

	beforeAll(async () => {
		settings.set({ GATEWAY_TIMEOUT_MS: '300' })
		app = await createApp({ probe: false, gateways: fakeRegistry(stripe, razorpay) })
		db = app.get(DatabaseService)
	})

	afterAll(async () => {
		settings.restore()
		await app.close()
	})

	beforeEach(async () => {
		await resetDatabase(db)
		stripe.calls.length = 0
		razorpay.calls.length = 0
		asha = await createSession(app, { role: 'customer', name: 'Asha' })
		customerId = (await db.customer.findUniqueOrThrow({ where: { userId: asha.userId } })).id
		branchId = (await db.branch.create({ data: { code: 'MAIN', name: 'Main' } })).id
	})

	afterEach(async () => {
		await assertCountersConsistent(db)
	})

	describe('which gateway pays (AC-5)', () => {
		it('uses Stripe while Razorpay is off, whatever the currency', async () => {
			const response = await pay(await makeInvoice('INV-1')).expect(201)

			expect(response.body.result.checkoutUrl).toMatch(/^https:\/\/checkout\.stripe\.com\//)
			expect((await db.paymentAttempt.findFirstOrThrow()).routingSnapshot).toEqual({
				gateway: 'stripe',
				reason: 'weighted',
				weights: { stripe: 100 },
				roll: expect.any(Number),
			})
			expect(razorpay.calls).toHaveLength(0)
		})

		it('uses Razorpay for an INR invoice once an admin enables it, and Stripe for USD', async () => {
			await enable(true)

			const inr = await pay(await makeInvoice('INV-2')).expect(201)
			const usd = await pay(await makeInvoice('INV-3', Currency.USD)).expect(201)

			expect(inr.body.result.checkoutUrl).toMatch(/^https:\/\/rzp\.io\//)
			expect(usd.body.result.checkoutUrl).toMatch(/^https:\/\/checkout\.stripe\.com\//)
			expect(razorpay.calls).toHaveLength(1)

			const attempts = await db.paymentAttempt.findMany({ orderBy: { createdAt: 'asc' } })

			expect(attempts.map(a => a.gateway)).toEqual(['RAZORPAY', 'STRIPE'])
			expect(attempts[0]?.routingSnapshot).toEqual({
				gateway: 'razorpay',
				reason: 'weighted',
				weights: { razorpay: 50 },
				roll: expect.any(Number),
			})
		})
	})

	describe('the webhook (AC-6, AC-7)', () => {
		const startPaid = async () => {
			await enable(true)
			await pay(await makeInvoice('INV-W')).expect(201)

			return db.paymentAttempt.findFirstOrThrow()
		}

		it('marks the payment paid, allocates, and pays the invoice', async () => {
			const attempt = await startPaid()
			const body = paidBody(attempt)

			await hook(body, sign(body)).expect(200)

			expect((await db.payment.findFirstOrThrow()).status).toBe(PaymentStatus.PAID)
			expect((await db.invoice.findFirstOrThrow()).status).toBe(InvoiceStatus.PAID)
			expect(await db.allocation.count()).toBe(1)
			expect((await db.paymentEvent.findFirstOrThrow()).gateway).toBe('RAZORPAY')
		})

		it('refuses a missing, wrong or tampered signature and stores nothing', async () => {
			const attempt = await startPaid()
			const body = paidBody(attempt)

			for (const signature of [undefined, sign(body, 'someone else'), sign(`${body} `)]) {
				const response = await hook(body, signature)

				expect(response.status).toBe(400)
				expect(response.body.code).toBe('WEBHOOK_SIGNATURE_INVALID')
			}

			expect(await db.paymentEvent.count()).toBe(0)
		})

		it('applies once for a repeat, even with a new event id header', async () => {
			const attempt = await startPaid()
			const body = paidBody(attempt)

			await hook(body, sign(body)).expect(200)
			await request(app.getHttpServer())
				.post('/api/v1/webhooks/razorpay')
				.set('content-type', 'application/json')
				.set('x-razorpay-signature', sign(body))
				.set('x-razorpay-event-id', 'evt_replayed_with_a_new_id')
				.send(body)
				.expect(200)

			expect(await db.paymentEvent.count()).toBe(1)
			expect(await db.allocation.count()).toBe(1)
		})

		it('records a link paid in part as an amount mismatch and changes no money', async () => {
			const attempt = await startPaid()
			const body = paidBody(attempt, { amount_paid: 10_000 })

			await hook(body, sign(body)).expect(200)

			expect(await db.paymentEvent.findFirstOrThrow()).toMatchObject({
				outcome: 'FAILED',
				processingError: 'amount_mismatch',
			})
			expect((await db.payment.findFirstOrThrow()).status).toBe(PaymentStatus.PENDING)
			expect(await db.allocation.count()).toBe(0)
		})

		it('closes the attempt on an expiry that reports an amount paid of 0, so the payment can be retried', async () => {
			const attempt = await startPaid()
			const entity = {
				id: attempt.providerReference,
				status: 'expired',
				amount: 80_000,
				amount_paid: 0,
				currency: 'INR',
				notes: { attempt_id: attempt.id },
			}
			const expired = JSON.stringify({
				event: 'payment_link.expired',
				payload: { payment_link: { entity } },
			})

			await hook(expired, sign(expired)).expect(200)

			expect(await db.paymentEvent.findFirstOrThrow()).toMatchObject({
				outcome: 'APPLIED',
				processingError: null,
			})
			expect((await db.paymentAttempt.findFirstOrThrow()).status).toBe(AttemptStatus.FAILED)
			expect((await db.payment.findFirstOrThrow()).status).toBe(PaymentStatus.FAILED)
		})

		it('treats an expiry as a failed attempt, and stores other events with nothing to apply', async () => {
			const attempt = await startPaid()
			const entity = { id: attempt.providerReference, notes: { attempt_id: attempt.id } }
			const expired = JSON.stringify({
				event: 'payment_link.expired',
				payload: { payment_link: { entity } },
			})
			const other = JSON.stringify({ event: 'order.paid', payload: {} })

			await hook(expired, sign(expired)).expect(200)
			await hook(other, sign(other)).expect(200)

			expect((await db.payment.findFirstOrThrow()).status).toBe(PaymentStatus.FAILED)
			expect((await db.paymentAttempt.findFirstOrThrow()).failureCode).toBe('expired')
			expect(await db.paymentEvent.count({ where: { outcome: 'DUPLICATE_STATE' } })).toBe(1)
		})

		it('answers 503 when the gateway has no adapter in this deployment', async () => {
			const plain = await createApp({ probe: false, gateways: fakeRegistry(stripe) })

			try {
				const body = '{"event":"payment_link.paid"}'
				const response = await request(plain.getHttpServer())
					.post('/api/v1/webhooks/razorpay')
					.set('content-type', 'application/json')
					.set('x-razorpay-signature', sign(body))
					.send(body)

				expect(response.status).toBe(503)
			} finally {
				await plain.close()
			}
		})
	})
})
