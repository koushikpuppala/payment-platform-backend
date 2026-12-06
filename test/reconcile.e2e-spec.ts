import type { INestApplication } from '@nestjs/common'
import { Clock } from '../src/common/clock/clock.js'
import { DatabaseService } from '../src/database/database.service.js'
import { Currency, InvoiceStatus, PaymentStatus } from '../src/generated/prisma/client.js'
import { OutboxWorker } from '../src/modules/outbox/outbox.worker.js'
import { ReconcileScheduler } from '../src/modules/payments/reconcile.scheduler.js'
import { createApp } from './app.js'
import { useEnv } from './env.js'
import { assertCountersConsistent } from './helpers/assertCountersConsistent.js'
import { FakeAdapter, fakeRegistry } from './helpers/fakeGateway.js'
import { createSession, type TestSession, withBearer } from './helpers/signIn.js'
import { checkoutEvent, postWebhook } from './helpers/stripeWebhook.js'
import { TestClock } from './helpers/testClock.js'
import { resetDatabase } from './resetDatabase.js'

describe('Reconciliation (e2e)', () => {
	const settings = useEnv()
	const clock = new TestClock()
	const adapter = new FakeAdapter()
	let app: INestApplication
	let db: DatabaseService
	let asha: TestSession
	let staff: TestSession
	let admin: TestSession
	let branchId: string
	let keys = 0

	const start = async () => {
		keys += 1

		const customer = await db.customer.findFirstOrThrow()
		const invoice = await db.invoice.create({
			data: {
				number: `INV-${keys}`,
				customerId: customer.id,
				branchId,
				currency: Currency.INR,
				totalMinor: 50_000n,
				status: InvoiceStatus.OPEN,
				issuedAt: new Date('2026-11-01T00:00:00Z'),
			},
		})
		const response = await withBearer(app, asha.accessToken)
			.post('/api/v1/payments')
			.set('Idempotency-Key', `rec-key-${keys.toString().padStart(6, '0')}`)
			.send({ invoiceId: invoice.id })
			.expect(201)
		const attempt = await db.paymentAttempt.findFirstOrThrow({
			where: { paymentId: response.body.result.paymentId },
		})

		return { paymentId: response.body.result.paymentId as string, attempt }
	}
	const reconcile = (session: TestSession, paymentId: string) =>
		withBearer(app, session.accessToken).post(`/api/v1/payments/${paymentId}/reconcile`)
	const say = (
		reference: string | null,
		kind: 'paid' | 'pending' | 'expired' | 'failed',
		amount = 50_000n,
	) => adapter.statuses.set(reference as string, { kind, amountMinor: amount, currency: 'INR' })

	beforeAll(async () => {
		settings.set({ GATEWAY_TIMEOUT_MS: '300' })
		app = await createApp({ probe: false, clock: clock as Clock, gateways: fakeRegistry(adapter) })
		db = app.get(DatabaseService)
	})

	afterAll(async () => {
		settings.restore()
		await app.close()
	})

	beforeEach(async () => {
		await resetDatabase(db)
		adapter.mode = 'ok'
		adapter.statusFails = false
		adapter.statuses.clear()
		asha = await createSession(app, { role: 'customer', name: 'Asha' })
		staff = await createSession(app, { role: 'staff' })
		admin = await createSession(app, { role: 'admin' })
		branchId = (await db.branch.create({ data: { code: 'MAIN', name: 'Main' } })).id
		await db.userBranch.create({ data: { userId: staff.userId, branchId } })
	})

	afterEach(async () => {
		await assertCountersConsistent(db)
	})

	it('settles a paid payment from the provider answer, once, and audits the actor', async () => {
		const { paymentId, attempt } = await start()

		say(attempt.providerReference, 'paid')

		const first = await reconcile(staff, paymentId).expect(200)

		expect(first.body.result).toMatchObject({ result: 'paid', paymentId })
		expect((await db.payment.findUniqueOrThrow({ where: { id: paymentId } })).status).toBe(
			PaymentStatus.PAID,
		)
		expect((await db.invoice.findFirstOrThrow()).status).toBe(InvoiceStatus.PAID)
		expect(await db.allocation.count()).toBe(1)

		const audit = await db.auditLog.findMany({ where: { entity: 'payment', action: 'UPDATE' } })

		expect(audit.some(row => row.actor === `user:${staff.userId}`)).toBe(true)

		// Run again: nothing more to do, and nothing changes.
		expect((await reconcile(staff, paymentId).expect(200)).body.result.result).toBe('nothing_to_do')
		expect(await db.allocation.count()).toBe(1)
		expect(await db.paymentEvent.count()).toBe(1)
	})

	it('treats the real webhook arriving later as a normal repeat', async () => {
		const { paymentId, attempt } = await start()

		say(attempt.providerReference, 'paid')
		await reconcile(admin, paymentId).expect(200)

		const event = checkoutEvent('checkout.session.completed', {
			id: attempt.providerReference as string,
			attemptId: attempt.id,
			amountTotal: 50_000,
		})

		await postWebhook(app, event.body, event.header).expect(200)

		expect((await db.payment.findUniqueOrThrow({ where: { id: paymentId } })).collectedMinor).toBe(
			50_000n,
		)
		expect(await db.allocation.count()).toBe(1)
	})

	it('settles an expired session as failed', async () => {
		const { paymentId, attempt } = await start()

		say(attempt.providerReference, 'expired')
		await reconcile(admin, paymentId).expect(200)

		expect((await db.payment.findUniqueOrThrow({ where: { id: paymentId } })).status).toBe(
			PaymentStatus.FAILED,
		)
		expect(
			(await db.paymentAttempt.findUniqueOrThrow({ where: { id: attempt.id } })).failureCode,
		).toBe('expired')
	})

	it('settles an expired session as failed even when the provider reports 0 paid', async () => {
		const { paymentId, attempt } = await start()

		say(attempt.providerReference, 'expired', 0n)
		await reconcile(admin, paymentId).expect(200)

		expect((await db.payment.findUniqueOrThrow({ where: { id: paymentId } })).status).toBe(
			PaymentStatus.FAILED,
		)
		expect(
			(await db.paymentEvent.findFirstOrThrow({ orderBy: { receivedAt: 'desc' } })).processingError,
		).toBeNull()
	})

	it('lifts a down gateway after an answer, and leaves a degraded one alone', async () => {
		const { paymentId, attempt } = await start()

		await db.$executeRaw`UPDATE gateway_health SET status = 'down', consecutive_failures = 5 WHERE gateway = 'stripe'`
		say(attempt.providerReference, 'pending')
		await reconcile(admin, paymentId).expect(200)
		expect(
			await db.gatewayHealth.findUniqueOrThrow({ where: { gateway: 'STRIPE' } }),
		).toMatchObject({ status: 'HEALTHY', consecutiveFailures: 0 })

		await db.$executeRaw`UPDATE gateway_health SET status = 'degraded', consecutive_failures = 3 WHERE gateway = 'stripe'`
		await reconcile(admin, paymentId).expect(200)
		expect(
			await db.gatewayHealth.findUniqueOrThrow({ where: { gateway: 'STRIPE' } }),
		).toMatchObject({ status: 'DEGRADED', consecutiveFailures: 3 })
	})

	it('changes nothing while the provider says pending', async () => {
		const { paymentId } = await start()
		const result = await reconcile(admin, paymentId).expect(200)

		expect(result.body.result.result).toBe('pending')
		expect(await db.paymentEvent.count()).toBe(0)
	})

	it('records a wrong amount as amount_mismatch and applies no money', async () => {
		const { paymentId, attempt } = await start()

		say(attempt.providerReference, 'paid', 1_000n)
		await reconcile(admin, paymentId).expect(200)

		expect(await db.paymentEvent.findFirstOrThrow()).toMatchObject({
			outcome: 'FAILED',
			processingError: 'amount_mismatch',
		})
		expect((await db.payment.findUniqueOrThrow({ where: { id: paymentId } })).status).toBe(
			PaymentStatus.PENDING,
		)
	})

	it('answers 503 when the provider cannot answer, changes nothing, and does not count against the gateway', async () => {
		const { paymentId } = await start()

		adapter.statusFails = true

		const response = await reconcile(admin, paymentId)

		expect(response.status).toBe(503)
		expect(
			(await db.gatewayHealth.findUniqueOrThrow({ where: { gateway: 'STRIPE' } }))
				.consecutiveFailures,
		).toBe(0)
		expect((await db.payment.findUniqueOrThrow({ where: { id: paymentId } })).status).toBe(
			PaymentStatus.PENDING,
		)
	})

	it('refuses a customer, and answers 404 for another branch and a missing payment', async () => {
		const { paymentId } = await start()
		const other = await createSession(app, { role: 'staff' })

		await reconcile(asha, paymentId).expect(403)
		await reconcile(other, paymentId).expect(404)
		await reconcile(admin, '0192f4b8-2a31-7c4e-8d55-6f1f1b0a7c10').expect(404)
	})

	describe('the scheduled run', () => {
		it('queues one job per attempt pending past the cutoff, runs it, and audits it as reconcile', async () => {
			const { paymentId, attempt } = await start()
			const scheduler = app.get(ReconcileScheduler)
			const worker = app.get(OutboxWorker)

			say(attempt.providerReference, 'paid')
			expect(await scheduler.enqueueStale()).toBe(0)

			clock.advanceSeconds(36 * 60)
			expect(await scheduler.enqueueStale()).toBe(1)
			// A second scan queues nothing while the first job is still waiting.
			expect(await scheduler.enqueueStale()).toBe(0)
			expect(await worker.runOnce()).toMatchObject({ claimed: 1, sent: 1 })

			expect((await db.payment.findUniqueOrThrow({ where: { id: paymentId } })).status).toBe(
				PaymentStatus.PAID,
			)

			const audit = await db.auditLog.findMany({ where: { entity: 'payment', action: 'UPDATE' } })

			expect(audit.some(row => row.actor === 'reconcile')).toBe(true)
			expect(await scheduler.enqueueStale()).toBe(0)
		})

		it('retries a job when the provider is down, and settles it once the provider answers', async () => {
			const { paymentId, attempt } = await start()
			const scheduler = app.get(ReconcileScheduler)
			const worker = app.get(OutboxWorker)

			clock.advanceSeconds(36 * 60)
			adapter.statusFails = true
			await scheduler.enqueueStale()
			expect(await worker.runOnce()).toMatchObject({ retried: 1 })

			adapter.statusFails = false
			say(attempt.providerReference, 'paid')
			clock.advanceSeconds(31)
			expect(await worker.runOnce()).toMatchObject({ sent: 1 })
			expect((await db.payment.findUniqueOrThrow({ where: { id: paymentId } })).status).toBe(
				PaymentStatus.PAID,
			)
		})
	})
})
