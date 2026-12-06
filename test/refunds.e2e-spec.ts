import type { INestApplication } from '@nestjs/common'
import { Clock } from '../src/common/clock/clock.js'
import { DatabaseService } from '../src/database/database.service.js'
import { Currency, InvoiceStatus, PaymentStatus } from '../src/generated/prisma/client.js'
import { OutboxWorker } from '../src/modules/outbox/outbox.worker.js'
import { createApp } from './app.js'
import { useEnv } from './env.js'
import { assertCountersConsistent } from './helpers/assertCountersConsistent.js'
import { FakeAdapter, fakeRegistry } from './helpers/fakeGateway.js'
import { createSession, type TestSession, withBearer } from './helpers/signIn.js'
import { checkoutEvent, postWebhook, refundEvent } from './helpers/stripeWebhook.js'
import { TestClock } from './helpers/testClock.js'
import { resetDatabase } from './resetDatabase.js'

describe('Refunds (e2e)', () => {
	const settings = useEnv()
	const clock = new TestClock()
	const adapter = new FakeAdapter()
	let app: INestApplication
	let db: DatabaseService
	let worker: OutboxWorker
	let asha: TestSession
	let staff: TestSession
	let admin: TestSession
	let paymentId: string
	let attemptId: string
	let invoiceId: string
	let keys = 0

	const as = (session: TestSession) => withBearer(app, session.accessToken)
	const refund = (
		amount: number,
		reason = 'CUSTOMER_REQUEST',
		session = staff,
		key?: string,
		attempt = attemptId,
	) => {
		keys += 1

		return as(session)
			.post('/api/v1/refunds')
			.set('Idempotency-Key', key ?? `refund-key-${keys.toString().padStart(6, '0')}`)
			.send({ paymentId, attemptId: attempt, amount, reason })
	}
	const nextPayKey = () => {
		keys += 1

		return `pay-key-${keys.toString().padStart(6, '0')}`
	}
	const payFully = async () => {
		const response = await as(asha)
			.post('/api/v1/payments')
			.set('Idempotency-Key', nextPayKey())
			.send({ invoiceId })
			.expect(201)
		const attempt = await db.paymentAttempt.findFirstOrThrow({
			where: { paymentId: response.body.result.paymentId },
			orderBy: { attemptNumber: 'desc' },
		})
		const event = checkoutEvent('checkout.session.completed', {
			id: attempt.providerReference as string,
			attemptId: attempt.id,
			amountTotal: 50_000,
		})

		await postWebhook(app, event.body, event.header).expect(200)

		return { paymentId: response.body.result.paymentId as string, attemptId: attempt.id }
	}

	beforeAll(async () => {
		settings.set({ GATEWAY_TIMEOUT_MS: '300' })
		app = await createApp({ probe: false, clock: clock as Clock, gateways: fakeRegistry(adapter) })
		db = app.get(DatabaseService)
		worker = app.get(OutboxWorker)
	})

	afterAll(async () => {
		settings.restore()
		await app.close()
	})

	beforeEach(async () => {
		await resetDatabase(db)
		adapter.mode = 'ok'
		adapter.refundCalls.length = 0
		adapter.refundAnswer = { providerRefundId: 're_test_1', status: 'pending' }
		asha = await createSession(app, { role: 'customer', name: 'Asha' })
		staff = await createSession(app, { role: 'staff' })
		admin = await createSession(app, { role: 'admin' })

		const customer = await db.customer.findFirstOrThrow()
		const branch = await db.branch.create({ data: { code: 'MAIN', name: 'Main' } })

		await db.userBranch.create({ data: { userId: staff.userId, branchId: branch.id } })
		invoiceId = (
			await db.invoice.create({
				data: {
					number: 'INV-F',
					customerId: customer.id,
					branchId: branch.id,
					currency: Currency.INR,
					totalMinor: 50_000n,
					status: InvoiceStatus.OPEN,
					issuedAt: new Date('2026-11-01T00:00:00Z'),
				},
			})
		).id
		;({ paymentId, attemptId } = await payFully())
	})

	afterEach(async () => {
		await assertCountersConsistent(db)
	})

	it('reserves the money at once: refund pending, counters moved, a job queued, audited', async () => {
		const response = await refund(20_000).expect(201)

		expect(response.body.result).toMatchObject({
			status: 'PENDING',
			amount: { amount: 20_000, currency: 'INR' },
			reason: 'CUSTOMER_REQUEST',
		})
		expect(await db.allocation.findFirstOrThrow()).toMatchObject({
			amountMinor: 50_000n,
			reversedMinor: 20_000n,
		})
		expect(await db.payment.findUniqueOrThrow({ where: { id: paymentId } })).toMatchObject({
			refundedMinor: 20_000n,
		})
		expect(await db.paymentAttempt.findUniqueOrThrow({ where: { id: attemptId } })).toMatchObject({
			refundedMinor: 20_000n,
		})
		// The invoice does not change until the provider confirms.
		expect(await db.invoice.findUniqueOrThrow({ where: { id: invoiceId } })).toMatchObject({
			allocatedMinor: 50_000n,
			creditedMinor: 0n,
		})
		expect(await db.outboxEvent.count({ where: { type: 'refund.create' } })).toBe(1)
		expect(await db.auditLog.count({ where: { entity: 'refund', action: 'CREATE' } })).toBe(1)
	})

	it('asks the provider in the background and settles from the verified refund event', async () => {
		const created = (await refund(20_000).expect(201)).body.result

		expect(await worker.runOnce()).toMatchObject({ sent: 1 })
		expect(adapter.refundCalls).toHaveLength(1)
		expect(adapter.refundCalls[0]).toMatchObject({
			refundId: created.id,
			amountMinor: 20_000n,
			currency: 'INR',
		})
		expect(await db.refund.findUniqueOrThrow({ where: { id: created.id } })).toMatchObject({
			status: 'PENDING',
			providerRefundId: 're_test_1',
		})

		const event = refundEvent({ id: created.id, amount: 20_000, status: 'succeeded' })

		await postWebhook(app, event.body, event.header).expect(200)

		expect(await db.refund.findUniqueOrThrow({ where: { id: created.id } })).toMatchObject({
			status: 'SUCCEEDED',
		})
		expect(await db.invoice.findUniqueOrThrow({ where: { id: invoiceId } })).toMatchObject({
			allocatedMinor: 30_000n,
			creditedMinor: 20_000n,
			status: InvoiceStatus.PAID,
		})
		expect(await db.creditNote.findFirstOrThrow()).toMatchObject({
			amountMinor: 20_000n,
			refundId: created.id,
		})

		// The same event again, and a late opposite answer, change nothing. The late failure is flagged for a person.
		await postWebhook(app, event.body, event.header).expect(200)

		const late = refundEvent({ id: created.id, amount: 20_000, status: 'failed' })

		await postWebhook(app, late.body, late.header).expect(200)
		expect(await db.creditNote.count()).toBe(1)
		expect(
			(await db.paymentEvent.findMany({ orderBy: { receivedAt: 'asc' } }))
				.map(e => e.outcome)
				.slice(-2),
		).toEqual(['APPLIED', 'FAILED'])
		expect(
			(await db.paymentEvent.findMany({ orderBy: { receivedAt: 'asc' } })).at(-1)?.processingError,
		).toBe('refund_reversed_after_success')
		expect(await db.refund.findUniqueOrThrow({ where: { id: created.id } })).toMatchObject({
			status: 'SUCCEEDED',
		})
	})

	it.each([
		['has no amount', { amount: null }],
		['has another amount', { amount: 19_999 }],
		['has another currency', { amount: 20_000, currency: 'usd' }],
	] as const)('leaves the refund pending when a refund event %s', async (_name, change) => {
		const created = (await refund(20_000).expect(201)).body.result

		await worker.runOnce()

		const event = refundEvent({ id: created.id, status: 'succeeded', ...change })

		await postWebhook(app, event.body, event.header).expect(200)

		expect(await db.refund.findUniqueOrThrow({ where: { id: created.id } })).toMatchObject({
			status: 'PENDING',
		})
		expect(
			await db.paymentEvent.findFirstOrThrow({ orderBy: { receivedAt: 'desc' } }),
		).toMatchObject({ outcome: 'FAILED', processingError: 'amount_mismatch' })
		expect(await db.creditNote.count()).toBe(0)
		await assertCountersConsistent(db)
	})

	it('settles in one step when the provider answers succeeded at once', async () => {
		adapter.refundAnswer = { providerRefundId: 're_now', status: 'succeeded' }

		const created = (await refund(10_000).expect(201)).body.result

		await worker.runOnce()

		expect(await db.refund.findUniqueOrThrow({ where: { id: created.id } })).toMatchObject({
			status: 'SUCCEEDED',
		})
		expect(await db.creditNote.count()).toBe(1)
	})

	it('gives the reservation back when the provider refuses', async () => {
		adapter.refundAnswer = {
			providerRefundId: null,
			status: 'failed',
			failureCode: 'refund_refused',
		}

		const created = (await refund(20_000).expect(201)).body.result

		await worker.runOnce()

		expect(await db.refund.findUniqueOrThrow({ where: { id: created.id } })).toMatchObject({
			status: 'FAILED',
			failureCode: 'refund_refused',
		})
		expect(await db.allocation.findFirstOrThrow()).toMatchObject({ reversedMinor: 0n })
		expect(await db.payment.findUniqueOrThrow({ where: { id: paymentId } })).toMatchObject({
			refundedMinor: 0n,
		})
		expect(await db.invoice.findUniqueOrThrow({ where: { id: invoiceId } })).toMatchObject({
			allocatedMinor: 50_000n,
		})
		// The full amount can be refunded again.
		await refund(50_000).expect(201)
	})

	it('retries a provider that cannot be reached, without double refunding', async () => {
		adapter.refundAnswer = 'throw'
		await refund(20_000).expect(201)
		expect(await worker.runOnce()).toMatchObject({ retried: 1 })

		adapter.refundAnswer = { providerRefundId: 're_ok', status: 'pending' }
		clock.advanceSeconds(31)
		expect(await worker.runOnce()).toMatchObject({ sent: 1 })
		expect(await db.refund.count()).toBe(1)
	})

	it('marks an invoice credited when it is refunded in full', async () => {
		adapter.refundAnswer = { providerRefundId: 're_full', status: 'succeeded' }
		await refund(50_000).expect(201)
		await worker.runOnce()

		expect(await db.invoice.findUniqueOrThrow({ where: { id: invoiceId } })).toMatchObject({
			allocatedMinor: 0n,
			creditedMinor: 50_000n,
			status: InvoiceStatus.CREDITED,
		})
	})

	describe('the cap (F-AC-1)', () => {
		it('refuses more than is left, including across refunds', async () => {
			await refund(30_000).expect(201)

			const over = await refund(30_000)

			expect(over.status).toBe(422)
			expect(over.body.code).toBe('REFUND_EXCEEDS_REFUNDABLE')
			await refund(20_000).expect(201)
			expect((await refund(1)).body.code).toBe('REFUND_EXCEEDS_REFUNDABLE')
		})

		it('lets only one of two parallel refunds take the same money', async () => {
			const answers = await Promise.all([refund(30_000), refund(30_000)])

			expect(answers.map(a => a.status).sort()).toEqual([201, 422])
			expect(await db.refund.count()).toBe(1)
		})

		it('refuses a zero, a negative and a fractional amount, and a payment that is not succeeded', async () => {
			await refund(0).expect(400)
			await refund(-5).expect(400)
			await refund(1.5).expect(400)

			const other = await db.paymentAttempt
				.create({
					data: {
						paymentId,
						attemptNumber: 9,
						gateway: 'STRIPE',
						status: 'FAILED',
						amountMinor: 50_000n,
						currency: Currency.INR,
						routingSnapshot: {},
					},
				})
				.catch(() => null)

			if (other)
				expect((await refund(100, 'CUSTOMER_REQUEST', staff, undefined, other.id)).status).toBe(422)
		})
	})

	describe('excess money (F-AC-2)', () => {
		it('refunds collected excess, and only up to it', async () => {
			// A second attempt that also succeeded leaves the amount of the invoice as excess.
			const second = await db.paymentAttempt.create({
				data: {
					paymentId,
					attemptNumber: 2,
					gateway: 'STRIPE',
					status: 'SUCCEEDED',
					amountMinor: 50_000n,
					currency: Currency.INR,
					providerReference: 'cs_test_second',
					routingSnapshot: {},
				},
			})

			await db.payment.update({
				where: { id: paymentId },
				data: { collectedMinor: { increment: 50_000n }, excessMinor: { increment: 50_000n } },
			})

			expect((await refund(60_000, 'EXCESS_COLLECTION', admin, undefined, second.id)).status).toBe(
				422,
			)

			const ok = await refund(20_000, 'EXCESS_COLLECTION', admin, undefined, second.id)

			expect(ok.status).toBe(201)
			expect(await db.payment.findUniqueOrThrow({ where: { id: paymentId } })).toMatchObject({
				excessMinor: 30_000n,
				refundedMinor: 20_000n,
			})
			expect(await db.allocation.findFirstOrThrow()).toMatchObject({ reversedMinor: 0n })

			adapter.refundAnswer = { providerRefundId: 're_x', status: 'succeeded' }
			await worker.runOnce()

			// An excess refund reverses no allocation, so no credit note and the invoice is untouched.
			expect(await db.creditNote.count()).toBe(0)
			expect(await db.invoice.findUniqueOrThrow({ where: { id: invoiceId } })).toMatchObject({
				allocatedMinor: 50_000n,
			})
		})

		it('refuses an excess refund when there is no excess', async () => {
			expect((await refund(100, 'EXCESS_COLLECTION')).status).toBe(422)
		})
	})

	describe('idempotency and access', () => {
		it('returns the same refund for the same key and body, and refuses the same key with another body', async () => {
			const first = await refund(10_000, 'CUSTOMER_REQUEST', staff, 'refund-same-key-0001').expect(
				201,
			)
			const again = await refund(10_000, 'CUSTOMER_REQUEST', staff, 'refund-same-key-0001').expect(
				201,
			)

			expect(again.body.result.id).toBe(first.body.result.id)
			expect(await db.refund.count()).toBe(1)
			expect(
				(await refund(11_000, 'CUSTOMER_REQUEST', staff, 'refund-same-key-0001')).body.code,
			).toBe('IDEMPOTENCY_KEY_REUSED')
			expect((await as(staff).post('/api/v1/refunds').send({})).status).toBe(400)
		})

		it('refuses a customer, and answers 404 for a payment in another branch', async () => {
			const other = await createSession(app, { role: 'staff' })

			await refund(100, 'CUSTOMER_REQUEST', asha).expect(403)
			await refund(100, 'CUSTOMER_REQUEST', other).expect(404)
			await refund(100, 'CUSTOMER_REQUEST', admin).expect(201)
		})

		it('lists refunds within the caller scope, with filters', async () => {
			await refund(10_000).expect(201)

			const list = await as(staff)
				.get(`/api/v1/refunds?paymentId=${paymentId}&status=PENDING`)
				.expect(200)
			const none = await as(await createSession(app, { role: 'staff' }))
				.get('/api/v1/refunds')
				.expect(200)

			expect(list.body.result).toHaveLength(1)
			expect(none.body.result).toEqual([])
			await as(staff).get('/api/v1/refunds?status=NOPE').expect(400)
		})
	})

	it('shows real refund totals in the staff review once a refund succeeded', async () => {
		adapter.refundAnswer = { providerRefundId: 're_rev', status: 'succeeded' }
		await refund(15_000).expect(201)
		await worker.runOnce()

		const review = await as(staff).get(`/api/v1/payments/${paymentId}/review`).expect(200)

		expect(review.body.result.refunded).toEqual({ amount: 15_000, currency: 'INR' })
		expect(await db.payment.findUniqueOrThrow({ where: { id: paymentId } })).toMatchObject({
			status: PaymentStatus.PAID,
		})
	})
})
