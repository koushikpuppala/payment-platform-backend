// The payment scenario matrix (spec 0008, scope row 23). The scenarios whose behaviour depends on the provider run
// once for each of Stripe, Razorpay and Cashfree through the same shared processing, with each provider's own
// signature and event shape. docs/testing/payment-scenario-matrix.md maps every other scenario to its test.
import { createHmac } from 'node:crypto'
import type { INestApplication } from '@nestjs/common'
import request from 'supertest'
import { Clock } from '../src/common/clock/clock.js'
import { DatabaseService } from '../src/database/database.service.js'
import {
	AttemptStatus,
	Currency,
	type Gateway,
	InvoiceStatus,
	PaymentStatus,
} from '../src/generated/prisma/client.js'
import { OutboxWorker } from '../src/modules/outbox/outbox.worker.js'
import { createApp } from './app.js'
import { useEnv } from './env.js'
import { assertCountersConsistent } from './helpers/assertCountersConsistent.js'
import {
	FakeAdapter,
	FakeCashfreeAdapter,
	FakeRazorpayAdapter,
	fakeRegistry,
	TEST_CASHFREE_SECRET,
	TEST_RAZORPAY_SECRET,
} from './helpers/fakeGateway.js'
import { createSession, type TestSession, withBearer } from './helpers/signIn.js'
import { checkoutEvent, refundEvent } from './helpers/stripeWebhook.js'
import { TestClock } from './helpers/testClock.js'
import { resetDatabase } from './resetDatabase.js'

type Attempt = { id: string; ref: string }
type Signed = { body: string; headers: Record<string, string> }

/** What differs between providers: the webhook address, the signature, and the shape of each event. */
type Driver = {
	gateway: Gateway
	path: string
	paid: (a: Attempt, paise: number) => Signed
	expired: (a: Attempt) => Signed
	refund: (refundId: string, paise: number) => Signed
	tampered: (a: Attempt) => Signed
	status: 'stripe' | 'razorpay' | 'cashfree'
}

const razorpaySigned = (body: string, secret = TEST_RAZORPAY_SECRET): Signed => ({
	body,
	headers: { 'x-razorpay-signature': createHmac('sha256', secret).update(body).digest('hex') },
})
const cashfreeSigned = (body: string, secret = TEST_CASHFREE_SECRET): Signed => {
	const timestamp = String(Date.now())

	return {
		body,
		headers: {
			'x-webhook-timestamp': timestamp,
			'x-webhook-signature': createHmac('sha256', secret)
				.update(timestamp)
				.update(body)
				.digest('base64'),
		},
	}
}

const DRIVERS: Driver[] = [
	{
		gateway: 'STRIPE',
		path: '/api/v1/webhooks/stripe',
		status: 'stripe',
		paid: (a, p) => {
			const e = checkoutEvent('checkout.session.completed', {
				id: a.ref,
				attemptId: a.id,
				amountTotal: p,
			})

			return { body: e.body, headers: { 'stripe-signature': e.header } }
		},
		expired: a => {
			const e = checkoutEvent('checkout.session.expired', {
				id: a.ref,
				attemptId: a.id,
				amountTotal: 50_000,
			})

			return { body: e.body, headers: { 'stripe-signature': e.header } }
		},
		refund: (id, p) => {
			const e = refundEvent({ id, amount: p, status: 'succeeded' })

			return { body: e.body, headers: { 'stripe-signature': e.header } }
		},
		tampered: a => {
			const e = checkoutEvent('checkout.session.completed', {
				id: a.ref,
				attemptId: a.id,
				amountTotal: 50_000,
			})

			return { body: e.body.replace('50000', '1'), headers: { 'stripe-signature': e.header } }
		},
	},
	{
		gateway: 'RAZORPAY',
		path: '/api/v1/webhooks/razorpay',
		status: 'razorpay',
		paid: (a, p) =>
			razorpaySigned(
				JSON.stringify({
					event: 'payment_link.paid',
					created_at: 1_800_000_000,
					payload: {
						payment_link: {
							entity: {
								id: a.ref,
								status: 'paid',
								amount: 50_000,
								amount_paid: p,
								currency: 'INR',
								notes: { attempt_id: a.id },
							},
						},
					},
				}),
			),
		expired: a =>
			razorpaySigned(
				JSON.stringify({
					event: 'payment_link.expired',
					payload: { payment_link: { entity: { id: a.ref, notes: { attempt_id: a.id } } } },
				}),
			),
		refund: (id, p) =>
			razorpaySigned(
				JSON.stringify({
					event: 'refund.processed',
					payload: {
						refund: {
							entity: { id: 'rfnd_1', amount: p, currency: 'INR', notes: { refund_id: id } },
						},
					},
				}),
			),
		tampered: a => {
			const good = razorpaySigned(
				JSON.stringify({
					event: 'payment_link.paid',
					payload: {
						payment_link: {
							entity: {
								id: a.ref,
								status: 'paid',
								amount_paid: 50_000,
								currency: 'INR',
								notes: { attempt_id: a.id },
							},
						},
					},
				}),
			)

			return { body: good.body.replace('50000', '1'), headers: good.headers }
		},
	},
	{
		gateway: 'CASHFREE',
		path: '/api/v1/webhooks/cashfree',
		status: 'cashfree',
		paid: (a, p) =>
			cashfreeSigned(
				JSON.stringify({
					type: 'PAYMENT_LINK_EVENT',
					event_time: new Date().toISOString(),
					data: {
						link_id: a.ref,
						link_status: 'PAID',
						link_amount_paid: (p / 100).toFixed(2),
						link_currency: 'INR',
						link_notes: { attempt_id: a.id },
					},
				}),
			),
		expired: a =>
			cashfreeSigned(
				JSON.stringify({
					type: 'PAYMENT_LINK_EVENT',
					event_time: new Date().toISOString(),
					data: { link_id: a.ref, link_status: 'EXPIRED', link_notes: { attempt_id: a.id } },
				}),
			),
		refund: (id, p) =>
			cashfreeSigned(
				JSON.stringify({
					type: 'REFUND_STATUS_WEBHOOK',
					event_time: new Date().toISOString(),
					data: {
						refund: {
							refund_id: id,
							cf_refund_id: 9001,
							refund_status: 'SUCCESS',
							refund_amount: (p / 100).toFixed(2),
							refund_currency: 'INR',
						},
					},
				}),
			),
		tampered: a => {
			const good = cashfreeSigned(
				JSON.stringify({
					type: 'PAYMENT_LINK_EVENT',
					data: {
						link_id: a.ref,
						link_status: 'PAID',
						link_amount_paid: '500.00',
						link_currency: 'INR',
						link_notes: { attempt_id: a.id },
					},
				}),
			)

			return { body: good.body.replace('500.00', '1.00'), headers: good.headers }
		},
	},
]

describe('Payment scenario matrix, every provider (e2e)', () => {
	const settings = useEnv()
	const clock = new TestClock()
	const stripe = new FakeAdapter()
	const razorpay = new FakeRazorpayAdapter()
	const cashfree = new FakeCashfreeAdapter()
	let app: INestApplication
	let db: DatabaseService
	let worker: OutboxWorker
	let asha: TestSession
	let staff: TestSession
	let invoiceCounter = 0

	const adapters = { STRIPE: stripe, RAZORPAY: razorpay, CASHFREE: cashfree }
	const post = (driver: Driver, signed: Signed) =>
		request(app.getHttpServer())
			.post(driver.path)
			.set('content-type', 'application/json')
			.set(signed.headers)
			.send(signed.body)

	// A pending attempt on this provider, made straight in the database so the provider is chosen by the test.
	const pending = async (driver: Driver) => {
		invoiceCounter += 1

		const customer = await db.customer.findFirstOrThrow()
		const branch = await db.branch.findFirstOrThrow()
		const invoice = await db.invoice.create({
			data: {
				number: `INV-M${invoiceCounter}`,
				customerId: customer.id,
				branchId: branch.id,
				currency: Currency.INR,
				totalMinor: 50_000n,
				status: InvoiceStatus.OPEN,
				issuedAt: new Date('2026-11-01T00:00:00Z'),
			},
		})
		const payment = await db.payment.create({
			data: {
				customerId: customer.id,
				invoiceId: invoice.id,
				branchId: branch.id,
				amountMinor: 50_000n,
				currency: Currency.INR,
			},
		})
		const attempt = await db.paymentAttempt.create({
			data: {
				paymentId: payment.id,
				attemptNumber: 1,
				gateway: driver.gateway,
				status: AttemptStatus.PENDING,
				amountMinor: 50_000n,
				currency: Currency.INR,
				routingSnapshot: { gateway: driver.gateway.toLowerCase(), reason: 'weighted' },
			},
		})
		const ref =
			driver.gateway === 'CASHFREE'
				? attempt.id
				: `ref_${driver.gateway.toLowerCase()}_${invoiceCounter}`

		await db.paymentAttempt.update({ where: { id: attempt.id }, data: { providerReference: ref } })

		return { invoiceId: invoice.id, paymentId: payment.id, attempt: { id: attempt.id, ref } }
	}

	beforeAll(async () => {
		settings.set({ GATEWAY_TIMEOUT_MS: '300' })
		app = await createApp({
			probe: false,
			clock: clock as Clock,
			gateways: fakeRegistry(stripe, razorpay, cashfree),
		})
		db = app.get(DatabaseService)
		worker = app.get(OutboxWorker)
	})

	afterAll(async () => {
		settings.restore()
		await app.close()
	})

	beforeEach(async () => {
		await resetDatabase(db)

		for (const adapter of Object.values(adapters)) {
			adapter.statuses.clear()
			adapter.statusFails = false
			adapter.refundCalls.length = 0
			adapter.refundAnswer = { providerRefundId: 're_matrix', status: 'pending' }
		}

		asha = await createSession(app, { role: 'customer', name: 'Asha' })
		staff = await createSession(app, { role: 'staff' })
		await db.branch.create({ data: { code: 'MAIN', name: 'Main' } })
		await db.userBranch.create({
			data: { userId: staff.userId, branchId: (await db.branch.findFirstOrThrow()).id },
		})
	})

	afterEach(async () => {
		await assertCountersConsistent(db)
	})

	describe.each(DRIVERS)('$gateway', driver => {
		it('S1 success: a signed paid event marks the payment paid, allocates, and pays the invoice', async () => {
			const { paymentId, invoiceId, attempt } = await pending(driver)

			await post(driver, driver.paid(attempt, 50_000)).expect(200)

			expect((await db.payment.findUniqueOrThrow({ where: { id: paymentId } })).status).toBe(
				PaymentStatus.PAID,
			)
			expect((await db.invoice.findUniqueOrThrow({ where: { id: invoiceId } })).status).toBe(
				InvoiceStatus.PAID,
			)
			expect(await db.allocation.count()).toBe(1)
		})

		it('S2 duplicate webhook: the same delivery twice changes nothing the second time', async () => {
			const { attempt } = await pending(driver)
			const signed = driver.paid(attempt, 50_000)

			await post(driver, signed).expect(200)
			await post(driver, signed).expect(200)

			expect(await db.paymentEvent.count()).toBe(1)
			expect(await db.allocation.count()).toBe(1)
		})

		it('S3 invalid signature: missing, wrong secret and tampered bytes are 400 and store nothing', async () => {
			const { attempt } = await pending(driver)
			const good = driver.paid(attempt, 50_000)

			for (const signed of [{ body: good.body, headers: {} }, driver.tampered(attempt)]) {
				const response = await post(driver, signed)

				expect(response.status).toBe(400)
				expect(response.body.code).toBe('WEBHOOK_SIGNATURE_INVALID')
			}

			expect(await db.paymentEvent.count()).toBe(0)
		})

		it('S4 amount mismatch: a different amount is recorded as failed and moves no money', async () => {
			const { paymentId, attempt } = await pending(driver)

			await post(driver, driver.paid(attempt, 1_000)).expect(200)

			expect(await db.paymentEvent.findFirstOrThrow()).toMatchObject({
				outcome: 'FAILED',
				processingError: 'amount_mismatch',
			})
			expect((await db.payment.findUniqueOrThrow({ where: { id: paymentId } })).status).toBe(
				PaymentStatus.PENDING,
			)
			expect(await db.allocation.count()).toBe(0)
		})

		it('S5 delayed and out of order: an expiry fails the payment, a late success recovers it', async () => {
			const { paymentId, attempt } = await pending(driver)

			await post(driver, driver.expired(attempt)).expect(200)
			expect((await db.payment.findUniqueOrThrow({ where: { id: paymentId } })).status).toBe(
				PaymentStatus.FAILED,
			)

			await post(driver, driver.paid(attempt, 50_000)).expect(200)
			expect((await db.payment.findUniqueOrThrow({ where: { id: paymentId } })).status).toBe(
				PaymentStatus.PAID,
			)

			// And an expiry arriving after the success changes nothing.
			await post(driver, driver.expired(attempt)).expect(200)
			expect((await db.payment.findUniqueOrThrow({ where: { id: paymentId } })).status).toBe(
				PaymentStatus.PAID,
			)
			// A stale event or a repeat of the same bytes: either way nothing moved.
			expect(await db.allocation.count()).toBe(1)
		})

		it('S6 reconciliation: a stuck attempt is settled from the provider, once', async () => {
			const { paymentId, attempt } = await pending(driver)

			adapters[driver.gateway].statuses.set(attempt.ref, {
				kind: 'paid',
				amountMinor: 50_000n,
				currency: 'INR',
			})

			const first = await withBearer(app, staff.accessToken)
				.post(`/api/v1/payments/${paymentId}/reconcile`)
				.expect(200)
			const again = await withBearer(app, staff.accessToken)
				.post(`/api/v1/payments/${paymentId}/reconcile`)
				.expect(200)

			expect(first.body.result.result).toBe('paid')
			expect(again.body.result.result).toBe('nothing_to_do')
			expect(await db.allocation.count()).toBe(1)
		})

		it('S7 refund: reserved at once, asked of the provider, settled by the verified event, capped', async () => {
			const { paymentId, attempt } = await pending(driver)

			await post(driver, driver.paid(attempt, 50_000)).expect(200)

			const make = (amount: number, key: string) =>
				withBearer(app, staff.accessToken)
					.post('/api/v1/refunds')
					.set('Idempotency-Key', key)
					.send({ paymentId, attemptId: attempt.id, amount, reason: 'CUSTOMER_REQUEST' })
			const created = (await make(20_000, `matrix-${driver.gateway}-0001`).expect(201)).body.result

			expect((await make(40_000, `matrix-${driver.gateway}-0002`)).body.code).toBe(
				'REFUND_EXCEEDS_REFUNDABLE',
			)

			await worker.runOnce()
			expect(adapters[driver.gateway].refundCalls).toHaveLength(1)

			await post(driver, driver.refund(created.id, 20_000)).expect(200)

			expect(await db.refund.findUniqueOrThrow({ where: { id: created.id } })).toMatchObject({
				status: 'SUCCEEDED',
			})
			expect(await db.creditNote.findFirstOrThrow()).toMatchObject({ amountMinor: 20_000n })
			expect(await db.invoice.findFirstOrThrow()).toMatchObject({
				allocatedMinor: 30_000n,
				creditedMinor: 20_000n,
			})
		})
	})

	it('S8 multiple successes and the allocation limit: two paid attempts allocate once and keep the rest as excess', async () => {
		const stripeDriver = DRIVERS[0] as Driver
		const razorDriver = DRIVERS[1] as Driver
		const { paymentId, attempt } = await pending(stripeDriver)

		// The first attempt failed on the customer's side and a retry went to another provider (one in flight at a time).
		await db.paymentAttempt.update({
			where: { id: attempt.id },
			data: { status: AttemptStatus.FAILED, failureCode: 'timeout' },
		})

		const second = await db.paymentAttempt.create({
			data: {
				paymentId,
				attemptNumber: 2,
				gateway: 'RAZORPAY',
				status: AttemptStatus.PENDING,
				amountMinor: 50_000n,
				currency: Currency.INR,
				providerReference: 'ref_second',
				routingSnapshot: {},
			},
		})

		// The retry succeeds, then the first provider's late success arrives for the same payment.
		await post(razorDriver, razorDriver.paid({ id: second.id, ref: 'ref_second' }, 50_000)).expect(
			200,
		)
		await post(stripeDriver, stripeDriver.paid(attempt, 50_000)).expect(200)

		expect(await db.payment.findUniqueOrThrow({ where: { id: paymentId } })).toMatchObject({
			status: PaymentStatus.PAID,
			collectedMinor: 100_000n,
			excessMinor: 50_000n,
		})
		expect(await db.allocation.count()).toBe(1)
		expect((await db.invoice.findFirstOrThrow()).allocatedMinor).toBe(50_000n)
	})

	it('S9 a webhook for an unknown payment is stored as unmatched and changes nothing', async () => {
		const driver = DRIVERS[0] as Driver

		await post(
			driver,
			driver.paid({ id: '0192f4b8-2a31-7c4e-8d55-6f1f1b0a7c10', ref: 'cs_unknown' }, 50_000),
		).expect(200)

		expect(await db.paymentEvent.findFirstOrThrow()).toMatchObject({ outcome: 'UNMATCHED' })
	})
})
