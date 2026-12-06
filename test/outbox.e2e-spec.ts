import type { INestApplication } from '@nestjs/common'
import { Clock } from '../src/common/clock/clock.js'
import { LoggerService } from '../src/common/logger/logger.service.js'
import { Configuration } from '../src/config/configuration.js'
import { DatabaseService } from '../src/database/database.service.js'
import { OutboxService } from '../src/modules/outbox/outbox.service.js'
import { OutboxWorker } from '../src/modules/outbox/outbox.worker.js'
import { createApp } from './app.js'
import { createSession, type TestRole, withBearer } from './helpers/signIn.js'
import { TestClock } from './helpers/testClock.js'
import { resetDatabase } from './resetDatabase.js'

describe('Outbox and worker (e2e)', () => {
	const clock = new TestClock()
	let app: INestApplication
	let db: DatabaseService
	let outbox: OutboxService
	let worker: OutboxWorker
	const tokens = {} as Record<TestRole, string>
	const calls: string[] = []
	let failWith: string | null = null

	const enqueue = (type = 'test.job', id = 'a1') =>
		db.$transaction(tx =>
			outbox.enqueue(tx, {
				type,
				aggregateType: 'test',
				aggregateId: id,
				payload: { amount: '100' },
			}),
		)

	beforeAll(async () => {
		app = await createApp({ probe: false, clock: clock as Clock })
		db = app.get(DatabaseService)
		outbox = app.get(OutboxService)
		worker = app.get(OutboxWorker)
		outbox.register('test.job', async event => {
			calls.push(event.id)

			if (failWith) throw new Error(failWith)
		})
	})

	afterAll(() => app.close())

	beforeEach(async () => {
		await resetDatabase(db)
		calls.length = 0
		failWith = null

		for (const role of ['customer', 'staff', 'admin'] as const)
			tokens[role] = (await createSession(app, { role })).accessToken
	})

	it('is off in tests unless asked for, so the clock and the tests drive it', () => {
		expect(app.get(Configuration).outboxWorkerEnabled).toBe(false)
	})

	it('writes the row in the caller transaction: a rollback leaves no job', async () => {
		await db
			.$transaction(async tx => {
				await outbox.enqueue(tx, {
					type: 'test.job',
					aggregateType: 't',
					aggregateId: 'x',
					payload: {},
				})
				throw new Error('rolled back')
			})
			.catch(() => undefined)

		expect(await db.outboxEvent.count()).toBe(0)
	})

	it('runs a due job once and marks it sent, and a second pass does nothing', async () => {
		await enqueue()

		expect(await worker.runOnce()).toMatchObject({ claimed: 1, sent: 1 })
		expect(await worker.runOnce()).toMatchObject({ claimed: 0 })
		expect(calls).toHaveLength(1)
		expect(await db.outboxEvent.findFirstOrThrow()).toMatchObject({ status: 'SENT', attempts: 0 })
	})

	it('leaves a job that is not due yet alone', async () => {
		await db.$transaction(tx =>
			outbox.enqueue(tx, {
				type: 'test.job',
				aggregateType: 't',
				aggregateId: 'later',
				payload: {},
				availableAt: new Date(clock.now().getTime() + 60_000),
			}),
		)

		expect((await worker.runOnce()).claimed).toBe(0)
		clock.advanceSeconds(61)
		expect((await worker.runOnce()).sent).toBe(1)
	})

	it('retries a failure later with a growing delay, keeping only a short code', async () => {
		await enqueue()
		failWith = 'provider_error'

		expect(await worker.runOnce()).toMatchObject({ retried: 1 })

		const first = await db.outboxEvent.findFirstOrThrow()

		expect(first).toMatchObject({ status: 'PENDING', attempts: 1, lastError: 'provider_error' })
		expect(first.availableAt.getTime() - clock.now().getTime()).toBe(30_000)

		// Not due yet.
		expect((await worker.runOnce()).claimed).toBe(0)
		clock.advanceSeconds(31)
		await worker.runOnce()

		const second = await db.outboxEvent.findFirstOrThrow()

		expect(second.attempts).toBe(2)
		expect(second.availableAt.getTime() - clock.now().getTime()).toBe(60_000)

		// A free text error never becomes the stored code: it could hold a payload or a secret.
		failWith = 'Card 4242 4242 failed for a@b.com'
		clock.advanceSeconds(61)
		await worker.runOnce()

		expect((await db.outboxEvent.findFirstOrThrow()).lastError).toBe('handler_failed')
	})

	it('succeeds on a later try without running the work twice', async () => {
		await enqueue()
		failWith = 'provider_error'
		await worker.runOnce()
		failWith = null
		clock.advanceSeconds(31)

		expect((await worker.runOnce()).sent).toBe(1)
		expect(await db.outboxEvent.findFirstOrThrow()).toMatchObject({
			status: 'SENT',
			lastError: null,
		})
	})

	it('makes a job dead after the maximum attempts, and an admin can requeue it', async () => {
		await enqueue()
		failWith = 'provider_error'

		for (let i = 0; i < 8; i += 1) {
			await worker.runOnce()
			clock.advanceSeconds(16 * 60)
		}

		const dead = await db.outboxEvent.findFirstOrThrow()

		expect(dead).toMatchObject({ status: 'DEAD', attempts: 8 })

		// The clock moved two hours, so the access tokens made earlier have expired: sign in again.
		tokens.admin = (await createSession(app, { role: 'admin' })).accessToken

		const list = await withBearer(app, tokens.admin).get('/api/v1/outbox?status=DEAD').expect(200)

		expect(list.body.result).toHaveLength(1)
		expect(JSON.stringify(list.body)).not.toContain('"amount"')

		await withBearer(app, tokens.admin).post(`/api/v1/outbox/${dead.id}/requeue`).expect(200)
		expect(await db.auditLog.count({ where: { entity: 'outbox_event', entityId: dead.id } })).toBe(
			1,
		)
		failWith = null

		expect((await worker.runOnce()).sent).toBe(1)
		// Only a dead job can be requeued.
		await withBearer(app, tokens.admin).post(`/api/v1/outbox/${dead.id}/requeue`).expect(404)
	})

	it('retries a job whose type has no handler, and does not lose it', async () => {
		await enqueue('unknown.type')

		expect(await worker.runOnce()).toMatchObject({ retried: 1 })
		expect((await db.outboxEvent.findFirstOrThrow()).lastError).toBe('no_handler')
	})

	it('never gives one row to two workers at the same moment', async () => {
		const second = new OutboxWorker(
			db,
			outbox,
			clock as Clock,
			app.get(Configuration),
			app.get(LoggerService),
		)

		await Promise.all([
			enqueue('test.job', '1'),
			enqueue('test.job', '2'),
			enqueue('test.job', '3'),
		])

		const runs = await Promise.all([worker.runOnce(), second.runOnce()])

		expect(calls).toHaveLength(3)
		expect(new Set(calls).size).toBe(3)
		expect(runs.reduce((sum, run) => sum + run.sent, 0)).toBe(3)
	})

	it('lets a dead or pending job come due again when a worker died holding it (the lease)', async () => {
		await enqueue()

		// Simulate a claim by a worker that then died: the row is leased, still pending.
		await db.$executeRaw`UPDATE outbox_events SET available_at = ${new Date(clock.now().getTime() + 60_000)}::timestamptz`
		expect((await worker.runOnce()).claimed).toBe(0)
		clock.advanceSeconds(61)
		expect((await worker.runOnce()).sent).toBe(1)
	})

	it('shows jobs to admin only, and refuses staff and customers', async () => {
		await withBearer(app, tokens.admin).get('/api/v1/outbox').expect(200)
		await withBearer(app, tokens.staff).get('/api/v1/outbox').expect(403)
		await withBearer(app, tokens.staff)
			.post('/api/v1/outbox/0192f4b8-2a31-7c4e-8d55-6f1f1b0a7c10/requeue')
			.expect(403)
		await withBearer(app, tokens.customer).get('/api/v1/outbox').expect(403)
		await withBearer(app, tokens.customer)
			.post('/api/v1/outbox/0192f4b8-2a31-7c4e-8d55-6f1f1b0a7c10/requeue')
			.expect(403)
	})
})
