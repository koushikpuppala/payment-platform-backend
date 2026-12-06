import type { INestApplication } from '@nestjs/common'
import request from 'supertest'
import { LoggerService } from '../src/common/logger/logger.service.js'
import { DatabaseService } from '../src/database/database.service.js'
import { Currency, InvoiceStatus } from '../src/generated/prisma/client.js'
import { AuditLogService } from '../src/modules/auditLog/auditLog.service.js'
import type { AuditLogLine } from '../src/types/logger.js'
import { createApp } from './app.js'
import { useEnv } from './env.js'
import { FakeAdapter, fakeRegistry } from './helpers/fakeGateway.js'
import { createSession, type TestRole, withBearer } from './helpers/signIn.js'
import { checkoutEvent, postWebhook } from './helpers/stripeWebhook.js'
import { TestClock } from './helpers/testClock.js'
import { resetDatabase } from './resetDatabase.js'

const PASSWORD = 'a long enough password 1'
const EMAIL = 'audit.person@example.com'

describe('Audit trail for security and payment events (e2e)', () => {
	const settings = useEnv()
	const clock = new TestClock()
	const adapter = new FakeAdapter()
	let app: INestApplication
	let db: DatabaseService
	let lines: AuditLogLine[]
	const tokens = {} as Record<TestRole, string>
	const as = (role: TestRole) => withBearer(app, tokens[role])
	const http = () => request(app.getHttpServer())
	const rows = (where: object = {}) =>
		db.auditLog.findMany({ where, orderBy: { createdAt: 'asc' } })

	beforeAll(async () => {
		settings.set({ GATEWAY_TIMEOUT_MS: '300' })
		app = await createApp({ probe: false, clock, gateways: fakeRegistry(adapter) })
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
		lines = []
		vi.spyOn(app.get(LoggerService), 'audit').mockImplementation(line => {
			lines.push(line)
		})

		for (const role of ['customer', 'staff', 'admin'] as const)
			tokens[role] = (await createSession(app, { role })).accessToken

		// The session helper writes no audit rows, so the tests below start from a clean table.
		await db.auditLog.deleteMany()
		lines = []
	})

	afterEach(() => vi.restoreAllMocks())

	it('has the new actions next to create, update and delete (AC-1)', async () => {
		const result = await db.$queryRaw<{ label: string }[]>`
			SELECT e.enumlabel AS label FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
			WHERE t.typname = 'AuditAction' ORDER BY e.enumsortorder`

		expect(result.map(row => row.label)).toEqual([
			'create',
			'update',
			'delete',
			'sign_in',
			'sign_out',
			'sign_out_all',
			'password_change',
			'password_reset',
			'email_verify',
			'account_lock',
			'user_status_change',
		])
	})

	it('masks a secret or an email that reaches an entry, in the row and in the file line (AC-2, AC-3)', async () => {
		const audit = app.get(AuditLogService)

		await audit.recordChange(
			tx => tx.branch.create({ data: { code: 'REDACT', name: 'Redaction test' } }),
			branch => ({
				action: 'CREATE',
				entity: 'branch',
				entityId: branch.id,
				newData: {
					code: branch.code,
					password: 'hunter2',
					passwordHash: '$argon2id$x',
					refreshToken: 'refresh-secret-value-qzx',
					apiKey: 'k',
					email: EMAIL,
					userEmail: EMAIL,
				},
				actor: 'user:custom-actor',
			}),
		)

		const [row] = await rows({ entity: 'branch' })
		const stored = JSON.stringify(row)

		expect(row?.actor).toBe('user:custom-actor')
		expect(row?.newData).toMatchObject({
			code: 'REDACT',
			password: '[REDACTED]',
			email: '[REDACTED]',
		})
		expect(lines.at(-1)?.actor).toBe('user:custom-actor')

		for (const secret of ['hunter2', '$argon2id', 'refresh-secret-value-qzx', EMAIL])
			expect(stored + JSON.stringify(lines)).not.toContain(secret)
	})

	describe('register, sign in and sign out (AC-4, AC-7, AC-8, AC-9)', () => {
		const register = () =>
			http()
				.post('/api/v1/auth/register')
				.send({ name: 'Audit Person', email: EMAIL, password: PASSWORD })
		const login = (password = PASSWORD) =>
			http().post('/api/v1/auth/login').send({ email: EMAIL, password })

		it('writes create user and sign in at register, sign in at login, and nothing for a wrong password', async () => {
			const registered = await register().expect(201)
			const userId = registered.body.result.user.id as string

			await login('wrong password at all 1').expect(401)
			await login().expect(200)

			const written = await rows()

			expect(written.map(row => `${row.action} ${row.entity}`)).toEqual([
				'CREATE user',
				'SIGN_IN session',
				'SIGN_IN session',
			])
			expect(written[0]).toMatchObject({ entityId: userId, actor: `user:${userId}` })
			expect(written[0]?.newData).toMatchObject({ roleName: 'customer' })
			expect(written[1]?.newData).toEqual({ userId })
		})

		it('writes one sign out row per ended session, and none for an unknown token', async () => {
			const first = (await register().expect(201)).body.result
			const userId = first.user.id as string

			await http()
				.post('/api/v1/auth/logout')
				.send({ refreshToken: first.tokens.refreshToken })
				.expect(200)
			await http()
				.post('/api/v1/auth/logout')
				.send({ refreshToken: first.tokens.refreshToken })
				.expect(200)
			await http()
				.post('/api/v1/auth/logout')
				.send({ refreshToken: 'x'.repeat(40) })
				.expect(200)

			const outs = await rows({ action: 'SIGN_OUT' })

			expect(outs).toHaveLength(1)
			expect(outs[0]).toMatchObject({ entity: 'session', actor: `user:${userId}` })
			expect(outs[0]?.newData).toEqual({ userId, reason: 'logout' })
		})

		it('writes a sign out row with reason reuse_detected when an old refresh token is replayed', async () => {
			const first = (await register().expect(201)).body.result.tokens
			const second = await http()
				.post('/api/v1/auth/refresh')
				.send({ refreshToken: first.refreshToken })
				.expect(200)

			expect(second.body.result.tokens.refreshToken).toBeTruthy()

			// Past the grace window, the old token is a replay.
			clock.advanceSeconds(60)
			await http()
				.post('/api/v1/auth/refresh')
				.send({ refreshToken: first.refreshToken })
				.expect(401)

			const outs = await rows({ action: 'SIGN_OUT' })

			expect(outs).toHaveLength(1)
			expect(outs[0]?.newData).toMatchObject({ reason: 'reuse_detected' })
		})

		it('leaves no password, token, hash or email in any row or file line', async () => {
			const registered = (await register().expect(201)).body.result
			const login = (
				await http()
					.post('/api/v1/auth/login')
					.send({ email: EMAIL, password: PASSWORD })
					.expect(200)
			).body.result

			await http()
				.post('/api/v1/auth/logout')
				.send({ refreshToken: registered.tokens.refreshToken })
				.expect(200)

			const everything = JSON.stringify(await rows()) + JSON.stringify(lines)
			const hash = (await db.user.findFirstOrThrow({ where: { email: EMAIL } })).passwordHash

			for (const secret of [
				PASSWORD,
				registered.tokens.refreshToken,
				login.tokens.refreshToken,
				registered.tokens.accessToken,
				hash,
				EMAIL,
			])
				expect(everything).not.toContain(secret)

			expect(lines.length).toBeGreaterThan(0)
		})
	})

	describe('every payment status change writes a row (AC-5)', () => {
		let invoiceId: string
		let customerId: string

		let keyCount = 0
		const keyOf = () => {
			keyCount += 1

			return `audit-key-${keyCount.toString().padStart(6, '0')}`
		}
		const pay = () =>
			as('customer').post('/api/v1/payments').set('Idempotency-Key', keyOf()).send({ invoiceId })
		// Rows of one transaction share a timestamp, so their order is not part of the contract: compare sorted.
		const changes = async () =>
			(await rows({ entity: { in: ['payment', 'payment_attempt', 'allocation', 'invoice'] } }))
				.map(
					row =>
						`${row.action} ${row.entity} ${JSON.stringify((row.oldData as { status?: string } | null)?.status ?? null)}->${JSON.stringify((row.newData as { status?: string } | null)?.status ?? null)}`,
				)
				.sort()

		beforeEach(async () => {
			const user = await db.customer.findFirstOrThrow()

			customerId = user.id

			const branch = await db.branch.create({ data: { code: 'AUD', name: 'Audit' } })

			invoiceId = (
				await db.invoice.create({
					data: {
						number: 'INV-AUD',
						customerId,
						branchId: branch.id,
						currency: Currency.INR,
						totalMinor: 50_000n,
						status: InvoiceStatus.OPEN,
						issuedAt: new Date('2026-11-01T00:00:00Z'),
					},
				})
			).id
		})

		it('covers create, the provider answer, a webhook success and an invoice update', async () => {
			const created = await pay().expect(201)
			const attempt = await db.paymentAttempt.findFirstOrThrow()
			const event = checkoutEvent('checkout.session.completed', {
				id: attempt.providerReference as string,
				attemptId: attempt.id,
				amountTotal: 50_000,
			})

			await postWebhook(app, event.body, event.header).expect(200)

			expect(await changes()).toEqual(
				[
					'CREATE payment null->"pending"',
					'CREATE payment_attempt null->"created"',
					'UPDATE payment_attempt "created"->"pending"',
					'UPDATE payment_attempt "pending"->"succeeded"',
					'UPDATE payment "pending"->"paid"',
					'CREATE allocation null->null',
					'UPDATE invoice "open"->"paid"',
				].sort(),
			)
			expect(created.body.result.paymentId).toBeTruthy()
		})

		it('covers a provider timeout: the attempt and the payment both fail on record', async () => {
			adapter.mode = 'hang'
			await pay().expect(504)

			expect(await changes()).toEqual(
				[
					'CREATE payment null->"pending"',
					'CREATE payment_attempt null->"created"',
					'UPDATE payment_attempt "created"->"failed"',
					'UPDATE payment "pending"->"failed"',
				].sort(),
			)
		})

		it('covers an expiry and a late success', async () => {
			await pay().expect(201)

			const attempt = await db.paymentAttempt.findFirstOrThrow()
			const ref = attempt.providerReference as string
			const fields = { id: ref, attemptId: attempt.id, amountTotal: 50_000 }
			const expired = checkoutEvent('checkout.session.expired', fields)
			const late = checkoutEvent('checkout.session.completed', fields)

			await postWebhook(app, expired.body, expired.header).expect(200)
			await postWebhook(app, late.body, late.header).expect(200)

			const seen = await changes()

			expect(seen).toContain('UPDATE payment_attempt "pending"->"failed"')
			expect(seen).toContain('UPDATE payment "pending"->"failed"')
			expect(seen).toContain('UPDATE payment_attempt "failed"->"succeeded"')
			expect(seen).toContain('UPDATE payment "failed"->"paid"')
		})
	})

	describe('reading it (AC-6)', () => {
		it('filters by actor and by a new action, and refuses staff and customers', async () => {
			const registered = await http()
				.post('/api/v1/auth/register')
				.send({ name: 'Audit Person', email: EMAIL, password: PASSWORD })
				.expect(201)
			const userId = registered.body.result.user.id as string

			const byActor = await as('admin').get(`/api/v1/audit-logs?actor=user:${userId}`).expect(200)
			const byAction = await as('admin').get('/api/v1/audit-logs?action=SIGN_IN').expect(200)

			expect(byActor.body.result.length).toBe(2)
			expect(byAction.body.result.map((row: { action: string }) => row.action)).toEqual(['SIGN_IN'])
			await as('admin').get('/api/v1/audit-logs?action=NOPE').expect(400)
			await as('staff').get('/api/v1/audit-logs').expect(403)
			await as('customer').get('/api/v1/audit-logs').expect(403)
		})
	})
})
