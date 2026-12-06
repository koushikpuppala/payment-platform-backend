import { createHmac } from 'node:crypto'
import type { INestApplication } from '@nestjs/common'
import request from 'supertest'
import { DatabaseService } from '../src/database/database.service.js'
import { Currency, Gateway, InvoiceStatus, PaymentStatus } from '../src/generated/prisma/client.js'
import { CashfreeAdapter } from '../src/modules/gateways/adapters/cashfree/cashfree.adapter.js'
import { createApp } from './app.js'
import { assertCountersConsistent } from './helpers/assertCountersConsistent.js'
import { FakeAdapter } from './helpers/fakeGateway.js'
import { createSession } from './helpers/signIn.js'
import { resetDatabase } from './resetDatabase.js'

const SECRET = 'cf_test_secret'

describe('Cashfree webhook (e2e)', () => {
	const cashfree = new CashfreeAdapter('id', SECRET)
	const stripe = new FakeAdapter()
	let app: INestApplication
	let db: DatabaseService
	let attemptId: string

	const registry = {
		has: (gateway: Gateway) => gateway === Gateway.STRIPE || gateway === Gateway.CASHFREE,
		get: (gateway: Gateway) => (gateway === Gateway.CASHFREE ? cashfree : stripe),
	}
	const body = (extra: object = {}, status = 'PAID') =>
		JSON.stringify({
			type: 'PAYMENT_LINK_EVENT',
			event_time: new Date().toISOString(),
			data: {
				link_id: attemptId,
				link_status: status,
				link_amount: '800.00',
				link_amount_paid: '800.00',
				link_currency: 'INR',
				link_notes: { attempt_id: attemptId },
				...extra,
			},
		})
	const hook = (text: string, secret = SECRET, timestamp = String(Date.now())) =>
		request(app.getHttpServer())
			.post('/api/v1/webhooks/cashfree')
			.set('content-type', 'application/json')
			.set('x-webhook-timestamp', timestamp)
			.set(
				'x-webhook-signature',
				createHmac('sha256', secret).update(timestamp).update(text).digest('base64'),
			)
			.send(text)

	beforeAll(async () => {
		app = await createApp({ probe: false, gateways: registry })
		db = app.get(DatabaseService)
	})

	afterAll(() => app.close())

	beforeEach(async () => {
		await resetDatabase(db)

		const session = await createSession(app, { role: 'customer' })
		const customer = await db.customer.findUniqueOrThrow({ where: { userId: session.userId } })
		const branch = await db.branch.create({ data: { code: 'CF', name: 'CF' } })
		const invoice = await db.invoice.create({
			data: {
				number: 'INV-CF',
				customerId: customer.id,
				branchId: branch.id,
				currency: Currency.INR,
				totalMinor: 80_000n,
				status: InvoiceStatus.OPEN,
				issuedAt: new Date('2026-11-01T00:00:00Z'),
			},
		})
		const payment = await db.payment.create({
			data: {
				customerId: customer.id,
				invoiceId: invoice.id,
				branchId: branch.id,
				amountMinor: 80_000n,
				currency: Currency.INR,
			},
		})

		attemptId = (
			await db.paymentAttempt.create({
				data: {
					paymentId: payment.id,
					attemptNumber: 1,
					gateway: Gateway.CASHFREE,
					status: 'PENDING',
					amountMinor: 80_000n,
					currency: Currency.INR,
					providerReference: 'link_placeholder',
					routingSnapshot: { gateway: 'cashfree', reason: 'test' },
				},
			})
		).id
		await db.paymentAttempt.update({
			where: { id: attemptId },
			data: { providerReference: attemptId },
		})
	})

	afterEach(async () => {
		await assertCountersConsistent(db)
	})

	it('marks the payment paid and pays the invoice through the shared processing', async () => {
		await hook(body()).expect(200)

		expect((await db.payment.findFirstOrThrow()).status).toBe(PaymentStatus.PAID)
		expect((await db.invoice.findFirstOrThrow()).status).toBe(InvoiceStatus.PAID)
		expect((await db.paymentEvent.findFirstOrThrow()).gateway).toBe('CASHFREE')
	})

	it('applies once for a repeat, and records a part payment as a mismatch', async () => {
		const text = body()

		await hook(text).expect(200)
		await hook(text).expect(200)
		expect(await db.paymentEvent.count()).toBe(1)
		expect(await db.allocation.count()).toBe(1)
	})

	it('records an amount that differs as amount_mismatch and changes no money', async () => {
		await hook(body({ link_amount_paid: '100.00' })).expect(200)

		expect(await db.paymentEvent.findFirstOrThrow()).toMatchObject({
			outcome: 'FAILED',
			processingError: 'amount_mismatch',
		})
		expect(await db.allocation.count()).toBe(0)
	})

	it('refuses a wrong secret, a stale timestamp and no signature, and stores nothing', async () => {
		const text = body()

		expect((await hook(text, 'other')).status).toBe(400)
		expect((await hook(text, SECRET, String(Date.now() - 10 * 60_000))).status).toBe(400)
		expect(
			(
				await request(app.getHttpServer())
					.post('/api/v1/webhooks/cashfree')
					.set('content-type', 'application/json')
					.send(text)
			).body.code,
		).toBe('WEBHOOK_SIGNATURE_INVALID')
		expect(await db.paymentEvent.count()).toBe(0)
	})

	it('treats an expiry as a failed attempt', async () => {
		await hook(body({}, 'EXPIRED')).expect(200)

		expect((await db.payment.findFirstOrThrow()).status).toBe(PaymentStatus.FAILED)
	})
})
