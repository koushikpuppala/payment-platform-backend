import type { INestApplication } from '@nestjs/common'
import { DatabaseService } from '../src/database/database.service.js'
import {
	AttemptStatus,
	Currency,
	InvoiceStatus,
	PaymentEventOutcome,
	PaymentStatus,
} from '../src/generated/prisma/client.js'
import { AuditLogService } from '../src/modules/auditLog/auditLog.service.js'
import { createApp } from './app.js'
import { useEnv } from './env.js'
import { assertCountersConsistent } from './helpers/assertCountersConsistent.js'
import { FakeAdapter, fakeRegistry } from './helpers/fakeGateway.js'
import { createSession, withBearer, type TestSession } from './helpers/signIn.js'
import { checkoutEvent, postWebhook, signBody } from './helpers/stripeWebhook.js'
import { resetDatabase } from './resetDatabase.js'

const TOTAL = 100_000n
let keyCounter = 0
const nextKey = () => {
	keyCounter += 1

	return `webhook-key-${keyCounter.toString().padStart(6, '0')}`
}

describe('Webhooks: verified Stripe event to invoice allocation (e2e)', () => {
	const settings = useEnv()
	const adapter = new FakeAdapter()
	let app: INestApplication
	let db: DatabaseService
	let asha: TestSession
	let ben: TestSession
	let staff: TestSession
	let branchId: string
	let ashaCustomerId: string
	let invoiceId: string

	// Starts a payment through the API and returns the ids the webhook will name.
	const startPayment = async (forInvoice = invoiceId) => {
		const response = await withBearer(app, asha.accessToken)
			.post('/api/v1/payments')
			.set('Idempotency-Key', nextKey())
			.send({ invoiceId: forInvoice })
			.expect(201)
		const attempt = await db.paymentAttempt.findFirstOrThrow({
			where: { paymentId: response.body.result.paymentId },
			orderBy: { attemptNumber: 'desc' },
		})

		return {
			paymentId: response.body.result.paymentId as string,
			attemptId: attempt.id,
			sessionId: attempt.providerReference as string,
			amount: Number(attempt.amountMinor),
		}
	}

	const send = (type: string, started: Awaited<ReturnType<typeof startPayment>>, extra = {}) => {
		const event = checkoutEvent(type, {
			id: started.sessionId,
			attemptId: started.attemptId,
			amountTotal: started.amount,
			...extra,
		})

		return postWebhook(app, event.body, event.header)
	}

	beforeAll(async () => {
		settings.set({ GATEWAY_TIMEOUT_MS: '300' })
		app = await createApp({ gateways: fakeRegistry(adapter) })
		db = app.get(DatabaseService)
	})

	afterAll(async () => {
		settings.restore()
		await app.close()
	})

	beforeEach(async () => {
		await resetDatabase(db)
		adapter.mode = 'ok'
		adapter.calls.length = 0
		asha = await createSession(app, { role: 'customer', name: 'Asha' })
		ben = await createSession(app, { role: 'customer', name: 'Ben' })
		staff = await createSession(app, { role: 'staff', name: 'Sam' })
		ashaCustomerId = (await db.customer.findUniqueOrThrow({ where: { userId: asha.userId } })).id
		branchId = (await db.branch.create({ data: { code: 'MAIN', name: 'Main' } })).id
		invoiceId = (
			await db.invoice.create({
				data: {
					number: 'INV-1',
					customerId: ashaCustomerId,
					branchId,
					currency: Currency.INR,
					totalMinor: TOTAL,
					status: InvoiceStatus.OPEN,
					issuedAt: new Date('2026-11-01T00:00:00Z'),
					items: {
						create: [
							{ description: 'Plan', quantity: 1, unitAmountMinor: TOTAL, amountMinor: TOTAL },
						],
					},
				},
			})
		).id
	})

	afterEach(async () => {
		await assertCountersConsistent(db)
	})

	describe('a verified success (AC-4, AC-9)', () => {
		it('marks the attempt and payment, allocates, and pays the invoice', async () => {
			const started = await startPayment()
			const response = await send('checkout.session.completed', started)

			expect(response.status).toBe(200)
			expect(response.body.message).toBe('Webhook received.')

			const payment = await db.payment.findUniqueOrThrow({ where: { id: started.paymentId } })
			const attempt = await db.paymentAttempt.findUniqueOrThrow({
				where: { id: started.attemptId },
			})
			const invoice = await db.invoice.findUniqueOrThrow({ where: { id: invoiceId } })
			const allocations = await db.allocation.findMany()
			const event = await db.paymentEvent.findFirstOrThrow()

			expect(payment).toMatchObject({
				status: PaymentStatus.PAID,
				collectedMinor: TOTAL,
				excessMinor: 0n,
			})
			expect(attempt.status).toBe(AttemptStatus.SUCCEEDED)
			expect(attempt.completedAt).toBeInstanceOf(Date)
			expect(invoice).toMatchObject({ status: InvoiceStatus.PAID, allocatedMinor: TOTAL })
			expect(allocations).toHaveLength(1)
			expect(allocations[0]).toMatchObject({ paymentId: started.paymentId, amountMinor: TOTAL })
			expect(event).toMatchObject({
				outcome: PaymentEventOutcome.APPLIED,
				paymentId: started.paymentId,
				attemptId: started.attemptId,
				eventType: 'checkout.session.completed',
			})
			expect(event.processedAt).toBeInstanceOf(Date)
			expect(event.providerEventAt).toBeInstanceOf(Date)

			const audited = await db.auditLog.findMany({
				where: { entity: { in: ['allocation', 'invoice'] } },
			})

			expect(audited.map(row => row.entity).sort()).toEqual(['allocation', 'invoice'])
		})

		it('also accepts async_payment_succeeded', async () => {
			const started = await startPayment()

			await send('checkout.session.async_payment_succeeded', started).expect(200)

			expect(
				(await db.payment.findUniqueOrThrow({ where: { id: started.paymentId } })).status,
			).toBe(PaymentStatus.PAID)
		})

		it('finds the attempt by the provider reference when the metadata is missing (AC-8)', async () => {
			const started = await startPayment()
			const event = checkoutEvent('checkout.session.completed', {
				id: started.sessionId,
				amountTotal: started.amount,
			})

			await postWebhook(app, event.body, event.header).expect(200)

			expect((await db.paymentEvent.findFirstOrThrow()).attemptId).toBe(started.attemptId)
			expect((await db.invoice.findUniqueOrThrow({ where: { id: invoiceId } })).status).toBe(
				InvoiceStatus.PAID,
			)
		})
	})

	describe('the signature (AC-1, AC-11)', () => {
		it('refuses a missing, a wrong and a stale signature, and stores nothing', async () => {
			const started = await startPayment()
			const good = checkoutEvent('checkout.session.completed', {
				id: started.sessionId,
				attemptId: started.attemptId,
				amountTotal: started.amount,
			})
			const wrongSecret = checkoutEvent(
				'checkout.session.completed',
				{ id: started.sessionId, attemptId: started.attemptId, amountTotal: started.amount },
				{ secret: 'whsec_someone_else' },
			)
			const staleAt = Date.now() - 10 * 60_000
			const stale = checkoutEvent(
				'checkout.session.completed',
				{ id: started.sessionId, attemptId: started.attemptId, amountTotal: started.amount },
				{ at: staleAt },
			)
			const tampered = good.body.replace(String(started.amount), String(started.amount - 1))

			for (const [body, header] of [
				[good.body, undefined],
				[wrongSecret.body, wrongSecret.header],
				[stale.body, stale.header],
				[tampered, good.header],
				[good.body, signBody('something else')],
			] as const) {
				const response = await postWebhook(app, body, header)

				expect(response.status).toBe(400)
				expect(response.body.code).toBe('WEBHOOK_SIGNATURE_INVALID')
			}

			expect(await db.paymentEvent.count()).toBe(0)
			expect(
				(await db.payment.findUniqueOrThrow({ where: { id: started.paymentId } })).status,
			).toBe(PaymentStatus.PENDING)
		})

		it('verifies the exact bytes, whatever their spacing', async () => {
			const started = await startPayment()
			const event = checkoutEvent(
				'checkout.session.completed',
				{ id: started.sessionId, attemptId: started.attemptId, amountTotal: started.amount },
				{ spaced: true },
			)

			expect(event.body).not.toBe(JSON.stringify(JSON.parse(event.body)))
			await postWebhook(app, event.body, event.header).expect(200)
			expect(await db.paymentEvent.count()).toBe(1)
		})

		it('needs no API key and no bearer', async () => {
			const started = await startPayment()
			const response = await send('checkout.session.completed', started)

			expect(response.status).toBe(200)
		})
	})

	describe('one transaction (AC-2, AC-3)', () => {
		it('answers 200 and changes nothing for a repeated event id', async () => {
			const started = await startPayment()
			const event = checkoutEvent('checkout.session.completed', {
				id: started.sessionId,
				attemptId: started.attemptId,
				amountTotal: started.amount,
			})

			await postWebhook(app, event.body, event.header).expect(200)
			await postWebhook(app, event.body, event.header).expect(200)

			expect(await db.paymentEvent.count()).toBe(1)
			expect(await db.allocation.count()).toBe(1)
			expect(
				(await db.payment.findUniqueOrThrow({ where: { id: started.paymentId } })).collectedMinor,
			).toBe(TOTAL)
		})

		it('applies once when the same event arrives twice at the same moment', async () => {
			const started = await startPayment()
			const event = checkoutEvent('checkout.session.completed', {
				id: started.sessionId,
				attemptId: started.attemptId,
				amountTotal: started.amount,
			})
			const [one, two] = await Promise.all([
				postWebhook(app, event.body, event.header),
				postWebhook(app, event.body, event.header),
			])

			expect([one.status, two.status]).toEqual([200, 200])
			expect(await db.paymentEvent.count()).toBe(1)
			expect(await db.allocation.count()).toBe(1)
		})

		it('rolls everything back when processing throws, and a redelivery succeeds', async () => {
			const started = await startPayment()
			const audit = app.get(AuditLogService)
			const spy = vi
				.spyOn(audit, 'recordInTransaction')
				.mockRejectedValueOnce(new Error('injected failure'))
			const event = checkoutEvent('checkout.session.completed', {
				id: started.sessionId,
				attemptId: started.attemptId,
				amountTotal: started.amount,
			})

			const failed = await postWebhook(app, event.body, event.header)

			expect(failed.status).toBe(500)
			expect(await db.paymentEvent.count()).toBe(0)
			expect(await db.allocation.count()).toBe(0)
			expect(
				(await db.payment.findUniqueOrThrow({ where: { id: started.paymentId } })).status,
			).toBe(PaymentStatus.PENDING)

			const again = await postWebhook(app, event.body, event.header)

			spy.mockRestore()
			expect(again.status).toBe(200)
			expect(
				(await db.payment.findUniqueOrThrow({ where: { id: started.paymentId } })).status,
			).toBe(PaymentStatus.PAID)
		})
	})

	describe('allocation caps (AC-5)', () => {
		it('allocates only what is still owed and keeps the rest as excess', async () => {
			const started = await startPayment()

			// Another payment settled 40,000 of the invoice in the meantime.
			const other = await db.payment.create({
				data: {
					customerId: ashaCustomerId,
					invoiceId,
					branchId,
					amountMinor: 40_000n,
					currency: Currency.INR,
					status: PaymentStatus.PAID,
					collectedMinor: 40_000n,
				},
			})

			await db.paymentAttempt.create({
				data: {
					paymentId: other.id,
					attemptNumber: 1,
					gateway: 'STRIPE',
					status: AttemptStatus.SUCCEEDED,
					amountMinor: 40_000n,
					currency: Currency.INR,
					routingSnapshot: { gateway: 'stripe', reason: 'only_gateway' },
				},
			})
			await db.allocation.create({
				data: { paymentId: other.id, invoiceId, currency: Currency.INR, amountMinor: 40_000n },
			})
			await db.invoice.update({ where: { id: invoiceId }, data: { allocatedMinor: 40_000n } })

			await send('checkout.session.completed', started).expect(200)

			const payment = await db.payment.findUniqueOrThrow({ where: { id: started.paymentId } })
			const allocation = await db.allocation.findFirstOrThrow({
				where: { paymentId: started.paymentId },
			})
			const invoice = await db.invoice.findUniqueOrThrow({ where: { id: invoiceId } })

			expect(allocation.amountMinor).toBe(60_000n)
			expect(payment).toMatchObject({ collectedMinor: TOTAL, excessMinor: 40_000n })
			expect(invoice).toMatchObject({ allocatedMinor: TOTAL, status: InvoiceStatus.PAID })
		})
	})

	describe('failures and late events (AC-6, AC-7)', () => {
		it('marks the attempt and the payment failed for an expired session', async () => {
			const started = await startPayment()

			await send('checkout.session.expired', started).expect(200)

			const attempt = await db.paymentAttempt.findUniqueOrThrow({
				where: { id: started.attemptId },
			})

			expect(attempt).toMatchObject({ status: AttemptStatus.FAILED, failureCode: 'expired' })
			expect(
				(await db.payment.findUniqueOrThrow({ where: { id: started.paymentId } })).status,
			).toBe(PaymentStatus.FAILED)
			expect((await db.paymentEvent.findFirstOrThrow()).outcome).toBe(PaymentEventOutcome.APPLIED)
		})

		it('records failure code payment_failed for a delayed payment that failed', async () => {
			const started = await startPayment()

			await send('checkout.session.async_payment_failed', started).expect(200)

			expect(
				(await db.paymentAttempt.findUniqueOrThrow({ where: { id: started.attemptId } }))
					.failureCode,
			).toBe('payment_failed')
		})

		it('changes nothing for an unpaid completed session (a delayed payment method)', async () => {
			const started = await startPayment()

			await send('checkout.session.completed', started, { paymentStatus: 'unpaid' }).expect(200)

			expect((await db.paymentEvent.findFirstOrThrow()).outcome).toBe(
				PaymentEventOutcome.DUPLICATE_STATE,
			)
			expect(
				(await db.payment.findUniqueOrThrow({ where: { id: started.paymentId } })).status,
			).toBe(PaymentStatus.PENDING)
		})

		it('treats an expiry that arrives after a success as stale', async () => {
			const started = await startPayment()

			await send('checkout.session.completed', started).expect(200)
			await send('checkout.session.expired', started).expect(200)

			const outcomes = (await db.paymentEvent.findMany({ orderBy: { receivedAt: 'asc' } })).map(
				row => row.outcome,
			)

			expect(outcomes).toEqual([PaymentEventOutcome.APPLIED, PaymentEventOutcome.STALE])
			expect(
				(await db.payment.findUniqueOrThrow({ where: { id: started.paymentId } })).status,
			).toBe(PaymentStatus.PAID)
		})

		it('recovers a payment that was marked failed when the success arrives late', async () => {
			const started = await startPayment()

			await send('checkout.session.expired', started).expect(200)
			await send('checkout.session.completed', started).expect(200)

			expect(
				(await db.payment.findUniqueOrThrow({ where: { id: started.paymentId } })).status,
			).toBe(PaymentStatus.PAID)
			expect((await db.invoice.findUniqueOrThrow({ where: { id: invoiceId } })).status).toBe(
				InvoiceStatus.PAID,
			)
			expect(await db.allocation.count()).toBe(1)
		})

		it('keeps a second success for a paid payment as excess, with no second allocation', async () => {
			const first = await startPayment()

			await send('checkout.session.expired', first).expect(200)

			const second = await startPayment()

			expect(second.paymentId).toBe(first.paymentId)
			expect(second.attemptId).not.toBe(first.attemptId)

			await send('checkout.session.completed', second).expect(200)
			await send('checkout.session.completed', first).expect(200)

			const payment = await db.payment.findUniqueOrThrow({ where: { id: first.paymentId } })

			expect(payment).toMatchObject({
				status: PaymentStatus.PAID,
				collectedMinor: TOTAL * 2n,
				excessMinor: TOTAL,
			})
			expect(await db.allocation.count()).toBe(1)
			expect(
				(await db.invoice.findUniqueOrThrow({ where: { id: invoiceId } })).allocatedMinor,
			).toBe(TOTAL)
			expect(
				(await db.paymentAttempt.findUniqueOrThrow({ where: { id: first.attemptId } })).status,
			).toBe(AttemptStatus.SUCCEEDED)
		})
	})

	describe('unmatched, mismatched and other events (AC-8)', () => {
		it('stores an event for an unknown session as unmatched, with no state change', async () => {
			const started = await startPayment()
			const event = checkoutEvent('checkout.session.completed', {
				id: 'cs_test_unknown',
				attemptId: '0192f4b8-2a31-7c4e-8d55-6f1f1b0a7c10',
				amountTotal: 5,
			})

			await postWebhook(app, event.body, event.header).expect(200)

			const row = await db.paymentEvent.findFirstOrThrow()

			expect(row).toMatchObject({ outcome: PaymentEventOutcome.UNMATCHED, paymentId: null })
			expect(
				(await db.payment.findUniqueOrThrow({ where: { id: started.paymentId } })).status,
			).toBe(PaymentStatus.PENDING)
		})

		it('stores a wrong amount or currency as failed with amount_mismatch, with no state change', async () => {
			const started = await startPayment()

			await send('checkout.session.completed', started, { amountTotal: started.amount - 1 }).expect(
				200,
			)
			await send('checkout.session.completed', started, { currency: 'usd' }).expect(200)

			const rows = await db.paymentEvent.findMany()

			expect(rows).toHaveLength(2)

			for (const row of rows)
				expect(row).toMatchObject({
					outcome: PaymentEventOutcome.FAILED,
					processingError: 'amount_mismatch',
					paymentId: started.paymentId,
				})

			expect(
				(await db.payment.findUniqueOrThrow({ where: { id: started.paymentId } })).status,
			).toBe(PaymentStatus.PENDING)
			expect(await db.allocation.count()).toBe(0)
		})

		it('treats metadata and reference naming different attempts as unmatched', async () => {
			const one = await startPayment()
			const other = await db.invoice.create({
				data: {
					number: 'INV-2',
					customerId: ashaCustomerId,
					branchId,
					currency: Currency.INR,
					totalMinor: TOTAL,
					status: InvoiceStatus.OPEN,
					issuedAt: new Date('2026-11-02T00:00:00Z'),
				},
			})
			const two = await startPayment(other.id)
			const event = checkoutEvent('checkout.session.completed', {
				id: one.sessionId,
				attemptId: two.attemptId,
				amountTotal: one.amount,
			})

			await postWebhook(app, event.body, event.header).expect(200)

			expect((await db.paymentEvent.findFirstOrThrow()).outcome).toBe(PaymentEventOutcome.UNMATCHED)
			expect(await db.allocation.count()).toBe(0)
		})

		it('stores any other event type with nothing to apply', async () => {
			const event = checkoutEvent('customer.created', { id: 'cus_1', amountTotal: 0 })

			await postWebhook(app, event.body, event.header).expect(200)

			expect(await db.paymentEvent.findFirstOrThrow()).toMatchObject({
				outcome: PaymentEventOutcome.DUPLICATE_STATE,
				paymentId: null,
			})
		})
	})

	describe('GET /api/v1/payments/:id (AC-10)', () => {
		it('shows the owner the status, the invoice and the newest attempt, and follows the webhook', async () => {
			const started = await startPayment()
			const read = () =>
				withBearer(app, asha.accessToken).get(`/api/v1/payments/${started.paymentId}`)

			const before = await read()

			expect(before.status).toBe(200)
			expect(before.body.result).toMatchObject({
				paymentId: started.paymentId,
				status: 'PENDING',
				amount: { amount: started.amount, currency: 'INR' },
				invoice: {
					number: 'INV-1',
					status: 'OPEN',
					outstanding: { amount: Number(TOTAL), currency: 'INR' },
				},
				attempt: { status: 'PENDING', failureCode: null },
			})

			await send('checkout.session.completed', started).expect(200)

			const after = await read()

			expect(after.body.result).toMatchObject({
				status: 'PAID',
				invoice: { status: 'PAID', outstanding: { amount: 0 } },
				attempt: { status: 'SUCCEEDED' },
			})
		})

		it("answers 404 for another customer's payment, a missing one and a staff user with no branch", async () => {
			const started = await startPayment()

			expect(
				(await withBearer(app, ben.accessToken).get(`/api/v1/payments/${started.paymentId}`))
					.status,
			).toBe(404)
			expect(
				(
					await withBearer(app, asha.accessToken).get(
						'/api/v1/payments/0192f4b8-2a31-7c4e-8d55-6f1f1b0a7c10',
					)
				).status,
			).toBe(404)
			expect(
				(await withBearer(app, staff.accessToken).get(`/api/v1/payments/${started.paymentId}`))
					.status,
			).toBe(404)
			expect((await withBearer(app, asha.accessToken).get('/api/v1/payments/nope')).status).toBe(
				400,
			)
		})
	})
})
