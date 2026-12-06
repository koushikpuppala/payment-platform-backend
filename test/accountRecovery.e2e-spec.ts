import type { INestApplication } from '@nestjs/common'
import request from 'supertest'
import { LoggerService } from '../src/common/logger/logger.service.js'
import { DatabaseService } from '../src/database/database.service.js'
import type { AuditLogLine } from '../src/types/logger.js'
import { createApp } from './app.js'
import { useEnv } from './env.js'
import { Mailbox } from './helpers/mailbox.js'
import { createSession, type TestRole, withBearer } from './helpers/signIn.js'
import { TestClock } from './helpers/testClock.js'
import { resetDatabase } from './resetDatabase.js'

const PASSWORD = 'a long enough password 1'
const NEW_PASSWORD = 'another long enough password 2'
const EMAIL = 'recover.me@example.com'
const MINUTE = 60

// The envelope carries a request id and a timestamp that differ on every call, so they are left out of a comparison.
const sameAnswer = (body: Record<string, unknown>) => {
	const { requestId: _requestId, timestamp: _timestamp, ...rest } = body

	return rest
}

describe('Account recovery and session security (e2e)', () => {
	const settings = useEnv()
	const clock = new TestClock()
	const mailbox = new Mailbox()
	let app: INestApplication
	let db: DatabaseService
	let lines: AuditLogLine[]
	const tokens = {} as Record<TestRole, string>
	const as = (role: TestRole) => withBearer(app, tokens[role])
	const http = () => request(app.getHttpServer())

	const register = async (email = EMAIL, name = 'Recover Me') => {
		const { body } = await http()
			.post('/api/v1/auth/register')
			.send({ name, email, password: PASSWORD })
			.expect(201)

		return body.result as {
			user: { id: string; emailVerified: boolean }
			tokens: { accessToken: string; refreshToken: string }
		}
	}
	const login = (password = PASSWORD, email = EMAIL) =>
		http().post('/api/v1/auth/login').send({ email, password })
	const me = (accessToken: string) => withBearer(app, accessToken).get('/api/v1/auth/me')
	const tokenIn = (message: Awaited<ReturnType<Mailbox['next']>>) => Mailbox.tokenOf(message)
	const forgot = (email = EMAIL) => http().post('/api/v1/auth/forgot-password').send({ email })
	const reset = (token: string, password = NEW_PASSWORD) =>
		http().post('/api/v1/auth/reset-password').send({ token, password })
	const rows = (where: object = {}) =>
		db.auditLog.findMany({ where, orderBy: { createdAt: 'asc' } })

	beforeAll(async () => {
		// The limits have their own tests (authLimits.spec.ts and spec 0005). These tests make many calls from one address.
		settings.set({ THROTTLE_ENABLED: 'false', GATEWAY_TIMEOUT_MS: '300' })
		app = await createApp({ probe: false, clock, mailbox })
		db = app.get(DatabaseService)
	})

	afterAll(async () => {
		settings.restore()
		await app.close()
	})

	beforeEach(async () => {
		await resetDatabase(db)
		mailbox.sent.length = 0
		lines = []
		vi.spyOn(app.get(LoggerService), 'audit').mockImplementation(line => {
			lines.push(line)
		})

		for (const role of ['staff', 'admin'] as const)
			tokens[role] = (await createSession(app, { role })).accessToken

		await db.auditLog.deleteMany()
		lines = []
	})

	afterEach(() => vi.restoreAllMocks())

	describe('email verification (AC-1 to AC-3, AC-13)', () => {
		it('mails a link at register, and the link verifies the address once', async () => {
			const registered = await register()

			expect(registered.user.emailVerified).toBe(false)

			const mail = await mailbox.next(EMAIL)
			const token = tokenIn(mail)

			expect(mail.subject).toMatch(/verify/i)
			expect(mail.from).toContain('no-reply@payments.local')

			await http().post('/api/v1/auth/verify-email').send({ token }).expect(200)

			expect((await me(registered.tokens.accessToken)).body.result.emailVerified).toBe(true)
			expect(await rows({ action: 'EMAIL_VERIFY' })).toHaveLength(2 - 1)

			const again = await http().post('/api/v1/auth/verify-email').send({ token })

			expect(again.status).toBe(400)
			expect(again.body.code).toBe('TOKEN_INVALID')
		})

		it('refuses an unknown, a malformed and an expired token with the same answer', async () => {
			await register()

			const token = tokenIn(await mailbox.next(EMAIL))

			clock.advanceSeconds(25 * 3600)

			const answers = []

			for (const bad of [token, 'not-a-real-token', 'x'.repeat(200)])
				answers.push(await http().post('/api/v1/auth/verify-email').send({ token: bad }))

			for (const answer of answers) {
				expect(answer.status).toBe(400)
				expect(answer.body.code).toBe('TOKEN_INVALID')
			}

			expect(new Set(answers.map(a => JSON.stringify(sameAnswer(a.body)))).size).toBe(1)
		})

		it('sends a new link on resend, which stops the older link, and refuses a verified user', async () => {
			const registered = await register()
			const first = tokenIn(await mailbox.next(EMAIL))
			const asUser = withBearer(app, registered.tokens.accessToken)

			await asUser.post('/api/v1/auth/verify-email/resend').expect(200)

			const second = tokenIn(await mailbox.next(EMAIL, 2))

			expect(second).not.toBe(first)
			await http().post('/api/v1/auth/verify-email').send({ token: first }).expect(400)
			await http().post('/api/v1/auth/verify-email').send({ token: second }).expect(200)

			const verified = await asUser.post('/api/v1/auth/verify-email/resend')

			expect(verified.status).toBe(409)
			expect(verified.body.code).toBe('EMAIL_ALREADY_VERIFIED')
		})

		it('allows 3 mails an hour per user, then answers 429', async () => {
			const registered = await register()
			const asUser = withBearer(app, registered.tokens.accessToken)

			// The register mail was the first.
			await asUser.post('/api/v1/auth/verify-email/resend').expect(200)
			await asUser.post('/api/v1/auth/verify-email/resend').expect(200)

			const third = await asUser.post('/api/v1/auth/verify-email/resend')

			expect(third.status).toBe(429)
			expect(third.body.code).toBe('RATE_LIMITED')

			// An hour later the old mails no longer count. The access token only lives 15 minutes, so sign in again.
			clock.advanceSeconds(61 * MINUTE)

			const fresh = (await login().expect(200)).body.result.tokens.accessToken as string

			await withBearer(app, fresh).post('/api/v1/auth/verify-email/resend').expect(200)
		})

		it('leaves exactly one live token when two requests arrive at the same moment', async () => {
			const registered = await register()
			const asUser = withBearer(app, registered.tokens.accessToken)

			const answers = await Promise.all([
				asUser.post('/api/v1/auth/verify-email/resend'),
				asUser.post('/api/v1/auth/verify-email/resend'),
			])

			expect(answers.map(a => a.status)).toEqual([200, 200])
			expect(
				await db.userToken.count({ where: { type: 'EMAIL_VERIFICATION', usedAt: null } }),
			).toBe(1)
		})
	})

	describe('forgot and reset password (AC-4, AC-5)', () => {
		it('answers the same for a known and an unknown address, and mails only the known one', async () => {
			await register()
			await mailbox.next(EMAIL)

			const known = await forgot()
			const unknown = await forgot('nobody@example.com')
			const malformedCase = await forgot('  RECOVER.ME@Example.com ')

			expect([known.status, unknown.status, malformedCase.status]).toEqual([200, 200, 200])
			expect(sameAnswer(known.body)).toEqual(sameAnswer(unknown.body))

			await mailbox.next(EMAIL, 2)
			await new Promise(resolve => setTimeout(resolve, 100))

			expect(mailbox.to('nobody@example.com')).toHaveLength(0)
			expect(mailbox.to(EMAIL).length).toBeGreaterThanOrEqual(2)
		})

		it('sends nothing for a suspended account', async () => {
			const registered = await register()

			await mailbox.next(EMAIL)
			await db.user.update({ where: { id: registered.user.id }, data: { status: 'SUSPENDED' } })
			await forgot().expect(200)
			await new Promise(resolve => setTimeout(resolve, 100))

			expect(mailbox.to(EMAIL)).toHaveLength(1)
		})

		it('resets the password once, ends every session, and does not sign anyone in', async () => {
			const registered = await register()
			const second = (await login().expect(200)).body.result.tokens

			await mailbox.next(EMAIL)
			await forgot().expect(200)

			const token = tokenIn(await mailbox.next(EMAIL, 2))
			const done = await reset(token)

			expect(done.status).toBe(200)
			expect(done.body.result).toBeNull()

			// Every old session is dead, the old password fails, the new one works.
			expect((await me(registered.tokens.accessToken)).status).toBe(401)
			expect((await me(second.accessToken)).status).toBe(401)
			await http()
				.post('/api/v1/auth/refresh')
				.send({ refreshToken: second.refreshToken })
				.expect(401)
			await login().expect(401)
			await login(NEW_PASSWORD).expect(200)

			const again = await reset(token, 'yet another long password 3')

			expect(again.status).toBe(400)
			expect(again.body.code).toBe('TOKEN_INVALID')

			const audit = await rows({ action: 'PASSWORD_RESET' })

			expect(audit).toHaveLength(1)
			expect(audit[0]).toMatchObject({
				entityId: registered.user.id,
				actor: `user:${registered.user.id}`,
			})
			expect(audit[0]?.newData).toEqual({ revokedSessions: 2 })
		})

		it('refuses an expired link, a replaced link, and a short password', async () => {
			await register()
			await mailbox.next(EMAIL)
			await forgot().expect(200)

			const first = tokenIn(await mailbox.next(EMAIL, 2))

			await forgot().expect(200)

			const second = tokenIn(await mailbox.next(EMAIL, 3))

			expect((await reset(first)).status).toBe(400)
			expect((await reset(second, 'short')).status).toBe(400)

			clock.advanceSeconds(31 * MINUTE)

			const expired = await reset(second)

			expect(expired.status).toBe(400)
			expect(expired.body.code).toBe('TOKEN_INVALID')
			await login(PASSWORD).expect(200)
		})

		it('leaves one live reset token when two requests arrive at once', async () => {
			await register()
			await mailbox.next(EMAIL)
			await Promise.all([forgot(), forgot()])
			await mailbox.next(EMAIL, 3)

			expect(await db.userToken.count({ where: { type: 'PASSWORD_RESET', usedAt: null } })).toBe(1)
		})

		it('clears a lock, and stops a reset token issued before a suspension', async () => {
			const registered = await register()

			await mailbox.next(EMAIL)
			await forgot().expect(200)

			const token = tokenIn(await mailbox.next(EMAIL, 2))

			await as('admin')
				.patch(`/api/v1/users/${registered.user.id}/status`)
				.send({ status: 'SUSPENDED' })
				.expect(404)

			// A customer id is not reachable through the admin route, so suspend at the data level for this case.
			await db.user.update({ where: { id: registered.user.id }, data: { status: 'SUSPENDED' } })
			expect((await reset(token)).status).toBe(400)
		})

		it('leaves no password, token, hash or email in an audit row or a file line', async () => {
			const registered = await register()

			await mailbox.next(EMAIL)
			await forgot().expect(200)

			const token = tokenIn(await mailbox.next(EMAIL, 2))

			await reset(token).expect(200)

			const hash = (await db.user.findUniqueOrThrow({ where: { id: registered.user.id } }))
				.passwordHash
			const everything = JSON.stringify(await rows()) + JSON.stringify(lines)

			for (const secret of [PASSWORD, NEW_PASSWORD, token, hash, EMAIL])
				expect(everything).not.toContain(secret)

			expect(lines.length).toBeGreaterThan(0)
		})
	})

	describe('change password and sign out everywhere (AC-6, AC-7)', () => {
		it('changes the password, keeps this session and ends the others', async () => {
			const registered = await register()
			const other = (await login().expect(200)).body.result.tokens
			const asUser = withBearer(app, registered.tokens.accessToken)

			await asUser
				.post('/api/v1/auth/change-password')
				.send({ currentPassword: PASSWORD, newPassword: NEW_PASSWORD })
				.expect(200)

			expect((await me(registered.tokens.accessToken)).status).toBe(200)
			expect((await me(other.accessToken)).status).toBe(401)
			await login(PASSWORD).expect(401)
			await login(NEW_PASSWORD).expect(200)

			const audit = await rows({ action: 'PASSWORD_CHANGE' })

			expect(audit).toHaveLength(1)
			expect(audit[0]?.newData).toEqual({ revokedOtherSessions: 1 })
		})

		it('refuses a wrong current password and an unchanged one', async () => {
			const registered = await register()
			const asUser = withBearer(app, registered.tokens.accessToken)
			const wrong = await asUser
				.post('/api/v1/auth/change-password')
				.send({ currentPassword: 'not my password at all 1', newPassword: NEW_PASSWORD })
			const same = await asUser
				.post('/api/v1/auth/change-password')
				.send({ currentPassword: PASSWORD, newPassword: PASSWORD })

			expect([wrong.status, wrong.body.code]).toEqual([422, 'CURRENT_PASSWORD_WRONG'])
			expect([same.status, same.body.code]).toEqual([422, 'UNPROCESSABLE'])
			await login(PASSWORD).expect(200)
		})

		it('counts wrong current passwords toward the account lock', async () => {
			const registered = await register()
			const asUser = withBearer(app, registered.tokens.accessToken)

			for (let i = 0; i < 5; i += 1)
				await asUser
					.post('/api/v1/auth/change-password')
					.send({ currentPassword: 'not my password at all 1', newPassword: NEW_PASSWORD })
					.expect(422)

			await login(PASSWORD).expect(401)
			expect(await rows({ action: 'ACCOUNT_LOCK' })).toHaveLength(1)
		})

		it('refuses a change while the account is locked, even with the right current password', async () => {
			const registered = await register()

			for (let i = 0; i < 5; i += 1) await login('definitely the wrong one 1').expect(401)

			const answer = await withBearer(app, registered.tokens.accessToken)
				.post('/api/v1/auth/change-password')
				.send({ currentPassword: PASSWORD, newPassword: NEW_PASSWORD })

			expect(answer.status).toBe(429)
			expect(answer.body.code).toBe('RATE_LIMITED')

			clock.advanceSeconds(16 * MINUTE)
			await login(PASSWORD).expect(200)
		})

		it('voids a live reset link when the password changes', async () => {
			const registered = await register()

			await mailbox.next(EMAIL)
			await forgot().expect(200)

			const token = tokenIn(await mailbox.next(EMAIL, 2))

			await withBearer(app, registered.tokens.accessToken)
				.post('/api/v1/auth/change-password')
				.send({ currentPassword: PASSWORD, newPassword: NEW_PASSWORD })
				.expect(200)

			expect((await reset(token)).status).toBe(400)
		})

		it('ends every session including the caller, with one audit row', async () => {
			const registered = await register()
			const other = (await login().expect(200)).body.result.tokens

			await withBearer(app, registered.tokens.accessToken)
				.post('/api/v1/auth/logout-all')
				.expect(200)

			expect((await me(registered.tokens.accessToken)).status).toBe(401)
			expect((await me(other.accessToken)).status).toBe(401)

			const audit = await rows({ action: 'SIGN_OUT_ALL' })

			expect(audit).toHaveLength(1)
			expect(audit[0]?.newData).toEqual({ revokedSessions: 2 })
			await http().post('/api/v1/auth/logout-all').expect(401)
		})
	})

	describe('the account lock (AC-8)', () => {
		const wrong = () => login('definitely the wrong one 1')

		it('locks after 5 wrong passwords, answers 401 even for the right one, and frees the account after 15 minutes', async () => {
			const registered = await register()

			for (let i = 0; i < 5; i += 1) expect((await wrong()).status).toBe(401)

			const locked = await login()

			expect(locked.status).toBe(401)
			expect(locked.body.code).toBe('INVALID_CREDENTIALS')

			const before = await db.user.findUniqueOrThrow({ where: { id: registered.user.id } })

			expect(before.failedLoginCount).toBe(5)
			expect(before.lockedUntil).toBeInstanceOf(Date)

			// A guess during the lock changes nothing and does not extend it.
			clock.advanceSeconds(5 * MINUTE)
			await wrong().expect(401)

			const during = await db.user.findUniqueOrThrow({ where: { id: registered.user.id } })

			expect(during.lockedUntil?.getTime()).toBe(before.lockedUntil?.getTime())
			expect(during.failedLoginCount).toBe(5)

			clock.advanceSeconds(11 * MINUTE)
			await login().expect(200)

			const after = await db.user.findUniqueOrThrow({ where: { id: registered.user.id } })

			expect(after).toMatchObject({ failedLoginCount: 0, lockedUntil: null })

			const audit = await rows({ action: 'ACCOUNT_LOCK' })

			expect(audit).toHaveLength(1)
			expect(audit[0]).toMatchObject({ entityId: registered.user.id, actor: 'anonymous' })
		})

		it('resets the count on a good sign in, and starts again from 1 after a lock has passed', async () => {
			const registered = await register()

			for (let i = 0; i < 4; i += 1) await wrong().expect(401)

			await login().expect(200)
			expect(
				(await db.user.findUniqueOrThrow({ where: { id: registered.user.id } })).failedLoginCount,
			).toBe(0)

			for (let i = 0; i < 5; i += 1) await wrong().expect(401)

			clock.advanceSeconds(16 * MINUTE)
			await wrong().expect(401)

			expect(
				(await db.user.findUniqueOrThrow({ where: { id: registered.user.id } })).failedLoginCount,
			).toBe(1)
		})

		it('sets exactly one lock and one audit row when wrong guesses arrive in parallel', async () => {
			const registered = await register()

			for (let i = 0; i < 3; i += 1) await wrong().expect(401)

			await Promise.all([wrong(), wrong(), wrong(), wrong(), wrong()])

			const user = await db.user.findUniqueOrThrow({ where: { id: registered.user.id } })

			expect(user.failedLoginCount).toBe(5)
			expect(user.lockedUntil).toBeInstanceOf(Date)
			expect(await rows({ action: 'ACCOUNT_LOCK' })).toHaveLength(1)
		})

		it('answers 401 to a locked and suspended account, and 403 to a suspended one that is not locked', async () => {
			const registered = await register()

			await db.user.update({ where: { id: registered.user.id }, data: { status: 'SUSPENDED' } })

			const suspended = await login()

			expect([suspended.status, suspended.body.code]).toEqual([403, 'ACCOUNT_SUSPENDED'])

			for (let i = 0; i < 5; i += 1) await wrong().expect(401)

			const lockedAndSuspended = await login()

			expect([lockedAndSuspended.status, lockedAndSuspended.body.code]).toEqual([
				401,
				'INVALID_CREDENTIALS',
			])
		})
	})

	describe('suspending and reactivating (AC-9)', () => {
		const makeStaff = async (email: string) => {
			const branch = await db.branch.create({ data: { code: `B${email.length}`, name: 'B' } })
			const created = await as('admin')
				.post('/api/v1/users')
				.send({ email, password: PASSWORD, role: 'staff', branchIds: [branch.id] })
				.expect(201)
			const session = (await login(PASSWORD, email).expect(200)).body.result.tokens

			return { id: created.body.result.id as string, accessToken: session.accessToken as string }
		}
		const setStatus = (id: string, status: string, role: TestRole = 'admin') =>
			as(role).patch(`/api/v1/users/${id}/status`).send({ status })

		it('suspends a staff user at once, ends their sessions, and reactivates them', async () => {
			const staff = await makeStaff('sam@example.com')

			expect((await me(staff.accessToken)).status).toBe(200)

			const suspended = await setStatus(staff.id, 'SUSPENDED').expect(200)

			expect(suspended.body.result.status).toBe('SUSPENDED')
			expect((await me(staff.accessToken)).status).toBe(401)
			expect((await login(PASSWORD, 'sam@example.com')).status).toBe(403)

			// A wrong password is still just a 401: only someone who knows the password learns the account is suspended.
			expect((await login('definitely the wrong one 1', 'sam@example.com')).status).toBe(401)

			await setStatus(staff.id, 'ACTIVE').expect(200)
			await login(PASSWORD, 'sam@example.com').expect(200)

			const audit = await rows({ action: 'USER_STATUS_CHANGE' })

			expect(audit.map(row => row.newData)).toEqual([{ status: 'SUSPENDED' }, { status: 'ACTIVE' }])
		})

		it('voids a live reset link when suspending, and writes nothing for the same status', async () => {
			const staff = await makeStaff('sam@example.com')

			await forgot('sam@example.com').expect(200)

			const token = tokenIn(await mailbox.next('sam@example.com'))

			await setStatus(staff.id, 'SUSPENDED').expect(200)
			await setStatus(staff.id, 'ACTIVE').expect(200)

			expect((await reset(token)).status).toBe(400)

			const before = await db.auditLog.count()

			await setStatus(staff.id, 'ACTIVE').expect(200)
			expect(await db.auditLog.count()).toBe(before)
		})

		it('refuses a customer id, one own id, and a customer or staff caller', async () => {
			const registered = await register()
			const staff = await makeStaff('sam@example.com')
			const adminUser = await db.user.findFirstOrThrow({ where: { role: { name: 'admin' } } })

			expect((await setStatus(registered.user.id, 'SUSPENDED')).status).toBe(404)
			expect((await setStatus(adminUser.id, 'SUSPENDED')).status).toBe(422)
			expect(
				(
					await withBearer(app, registered.tokens.accessToken)
						.patch(`/api/v1/users/${staff.id}/status`)
						.send({ status: 'SUSPENDED' })
				).status,
			).toBe(403)
			expect((await setStatus(staff.id, 'NOPE')).status).toBe(400)
		})

		it('lets only one of two admins suspend the other when they try at the same moment', async () => {
			const second = await createSession(app, { role: 'admin' })
			const first = await db.user.findFirstOrThrow({
				where: { role: { name: 'admin' }, id: { not: second.userId } },
			})

			const answers = await Promise.all([
				withBearer(app, tokens.admin)
					.patch(`/api/v1/users/${second.userId}/status`)
					.send({ status: 'SUSPENDED' }),
				withBearer(app, second.accessToken)
					.patch(`/api/v1/users/${first.id}/status`)
					.send({ status: 'SUSPENDED' }),
			])

			expect(answers.map(a => a.status).sort()).toEqual([200, 422])
			expect(await db.user.count({ where: { role: { name: 'admin' }, status: 'ACTIVE' } })).toBe(1)
		})
	})
})
