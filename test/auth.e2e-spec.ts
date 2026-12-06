import type { INestApplication } from '@nestjs/common'
import request from 'supertest'
import { TokenService } from '../src/common/auth/token.service.js'
import { DatabaseService } from '../src/database/database.service.js'
import { UserStatus } from '../src/generated/prisma/client.js'
import { createApp } from './app.js'
import { useEnv } from './env.js'
import { createSession, withBearer } from './helpers/signIn.js'
import { resetDatabase } from './resetDatabase.js'

const KEY = 'e2e-service-key'
const PASSWORD = 'correct horse battery staple'

type Body = {
	error?: boolean
	code?: string
	message?: string
	result: {
		user: { id: string; email: string; role: string; name: string | null }
		tokens: {
			accessToken: string
			accessTokenExpiresIn: number
			refreshToken: string | null
			refreshTokenExpiresIn: number
		}
	}
}

describe('Sign in: register, login and me (e2e)', () => {
	const env = useEnv()
	let app: INestApplication
	let db: DatabaseService

	// Every call carries the service key, as the Next server does. `bearer` adds a signed in user on top.
	const api = () => request(app.getHttpServer())
	const post = (url: string) => api().post(url).set('x-api-key', KEY)
	const get = (url: string) => api().get(url).set('x-api-key', KEY)
	const as = (accessToken: string) => ({
		get: (url: string) => withBearer(app, accessToken).get(url).set('x-api-key', KEY),
	})
	const register = (body: object) => post('/api/v1/auth/register').send(body)

	beforeAll(async () => {
		env.set({ API_KEY: KEY })
		app = await createApp()
		db = app.get(DatabaseService)
	})

	afterAll(async () => {
		env.restore()
		await app.close()
	})

	beforeEach(() => resetDatabase(db))

	// covers: spec 0005 AC-1, AC-3, AC-6, AC-7, AC-11
	describe('the happy path', () => {
		it('registers a customer, then reads them with the returned access token', async () => {
			const created = await register({
				name: '  Asha Rao  ',
				email: '  Asha@Example.COM ',
				password: PASSWORD,
			}).expect(201)
			const body = created.body as Body

			expect(body.result.user).toMatchObject({
				email: 'asha@example.com',
				role: 'customer',
				name: 'Asha Rao',
			})
			expect(body.result.tokens.accessTokenExpiresIn).toBe(900)
			expect(body.result.tokens.refreshToken).toMatch(/^[A-Za-z0-9_-]{43}$/)
			// 7 idle days, counted by the backend.
			expect(body.result.tokens.refreshTokenExpiresIn).toBeGreaterThan(7 * 86_400 - 5)
			expect(body.result.tokens.refreshTokenExpiresIn).toBeLessThanOrEqual(7 * 86_400)

			const me = await as(body.result.tokens.accessToken).get('/api/v1/auth/me').expect(200)

			expect(me.body.result).toEqual({
				id: body.result.user.id,
				email: 'asha@example.com',
				role: 'customer',
				name: 'Asha Rao',
				emailVerified: false,
			})
		})

		it('writes the user, the customer and the session in one go, with the refresh token only as a hash', async () => {
			const { body } = (await register({
				name: 'Asha',
				email: 'asha@example.com',
				password: PASSWORD,
			}).expect(201)) as { body: Body }
			const user = await db.user.findUniqueOrThrow({
				where: { email: 'asha@example.com' },
				include: { role: true, customer: true, sessions: true },
			})

			expect(user).toMatchObject({ status: UserStatus.ACTIVE, emailVerifiedAt: null })
			expect(user.role.name).toBe('customer')
			expect(user.customer?.name).toBe('Asha')
			expect(user.sessions).toHaveLength(1)
			expect(user.sessions[0]?.refreshTokenHash).toMatch(/^[0-9a-f]{64}$/)
			expect(user.sessions[0]?.refreshTokenHash).not.toBe(body.result.tokens.refreshToken)
			expect(user.sessions[0]).toMatchObject({ revokedAt: null, previousRefreshTokenHash: null })
		})

		it('signs in a customer, a staff member and an admin on the same route', async () => {
			await register({ name: 'Asha', email: 'asha@example.com', password: PASSWORD }).expect(201)
			await createSession(app, { role: 'staff', email: 'sam@example.com', password: PASSWORD })
			await createSession(app, { role: 'admin', email: 'ada@example.com', password: PASSWORD })

			for (const [email, role, name] of [
				['asha@example.com', 'customer', 'Asha'],
				['sam@example.com', 'staff', null],
				['ada@example.com', 'admin', null],
			] as const) {
				const login = (await post('/api/v1/auth/login')
					.send({ email, password: PASSWORD })
					.expect(200)) as {
					body: Body
				}

				expect(login.body.result.user).toMatchObject({ email, role, name })

				const me = await as(login.body.result.tokens.accessToken).get('/api/v1/auth/me').expect(200)

				expect(me.body.result).toMatchObject({ email, role, name })
			}

			// Three sign ins by session helpers and one register: a sign in adds one session each.
			expect(await db.session.count()).toBe(3 + 3)
		})

		it('takes the email in any letter case and with spaces when signing in', async () => {
			await register({ name: 'Asha', email: 'asha@example.com', password: PASSWORD }).expect(201)

			await post('/api/v1/auth/login')
				.send({ email: '  ASHA@Example.com ', password: PASSWORD })
				.expect(200)
		})

		it('records the client address and user agent on the session, from the trusted forwarded headers', async () => {
			await post('/api/v1/auth/register')
				.set('x-forwarded-for', '198.51.100.7')
				.set('x-client-user-agent', 'Browser/9.0')
				.send({ name: 'Asha', email: 'asha@example.com', password: PASSWORD })
				.expect(201)

			expect(await db.session.findFirst()).toMatchObject({
				ipAddress: '198.51.100.7',
				userAgent: 'Browser/9.0',
			})
		})

		it('cuts a very long user agent to 255 characters', async () => {
			await post('/api/v1/auth/register')
				.set('x-client-user-agent', 'a'.repeat(600))
				.send({ name: 'Asha', email: 'asha@example.com', password: PASSWORD })
				.expect(201)

			expect((await db.session.findFirstOrThrow()).userAgent).toHaveLength(255)
		})
	})

	// covers: spec 0005 AC-1 (validation), AC-5 (nothing secret in an answer)
	describe('register validation', () => {
		const valid = { name: 'Asha', email: 'asha@example.com', password: PASSWORD }

		it.each([
			['a role', { role: 'admin' }],
			['any other extra field', { isAdmin: true }],
		])('refuses %s in the body and creates nothing', async (_label, extra) => {
			const res = await register({ ...valid, ...extra }).expect(400)

			expect(res.body.code).toBe('VALIDATION_FAILED')
			expect(await db.user.count()).toBe(0)
		})

		it.each([
			['a password of 11 characters', { password: 'a'.repeat(11) }],
			['a password of 129 characters', { password: 'a'.repeat(129) }],
			['a password of six emoji (12 UTF-16 units but 6 characters)', { password: '😀'.repeat(6) }],
			['an empty name', { name: '   ' }],
			['a name of 101 characters', { name: 'n'.repeat(101) }],
			['an email that is not an address', { email: 'not-an-email' }],
			['an email of 255 characters', { email: `${'a'.repeat(243)}@example.com` }],
			['a number as the password', { password: 123456789012 }],
			['a missing password', { password: undefined }],
		])('refuses %s', async (_label, change) => {
			const res = await register({ ...valid, ...change }).expect(400)

			expect(res.body.code).toBe('VALIDATION_FAILED')
			expect(await db.user.count()).toBe(0)
		})

		it.each([
			['exactly 12 characters', 'a'.repeat(12)],
			['exactly 128 characters', 'a'.repeat(128)],
			['twelve emoji (24 UTF-16 units, 12 characters)', '😀'.repeat(12)],
			['spaces and no composition rule', ' '.repeat(12)],
		])('accepts a password of %s', async (_label, password) => {
			await register({ ...valid, password }).expect(201)
		})

		it('does not trim the password: the spaces are part of it', async () => {
			await register({ ...valid, password: `  ${PASSWORD}  ` }).expect(201)

			await post('/api/v1/auth/login').send({ email: valid.email, password: PASSWORD }).expect(401)
			await post('/api/v1/auth/login')
				.send({ email: valid.email, password: `  ${PASSWORD}  ` })
				.expect(200)
		})

		it('stores only an Argon2id hash and never returns it, the password or a token hash', async () => {
			const res = await register(valid).expect(201)
			const user = await db.user.findUniqueOrThrow({ where: { email: valid.email } })
			const text = JSON.stringify(res.body)

			expect(user.passwordHash).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/)
			expect(text).not.toContain(user.passwordHash)
			expect(text).not.toContain(PASSWORD)
			expect(text).not.toMatch(/argon2/i)
			expect(text).not.toMatch(/passwordHash|refreshTokenHash/)
		})
	})

	// covers: spec 0005 AC-2
	describe('a taken email', () => {
		it('answers 409 EMAIL_TAKEN for the same address in any letter case, and creates nothing more', async () => {
			await register({ name: 'Asha', email: 'asha@example.com', password: PASSWORD }).expect(201)

			const again = await register({
				name: 'Other',
				email: 'ASHA@example.COM',
				password: PASSWORD,
			}).expect(409)

			expect(again.body.code).toBe('EMAIL_TAKEN')
			expect(await db.user.count()).toBe(1)
			expect(await db.customer.count()).toBe(1)
			expect(await db.session.count()).toBe(1)
		})

		it('lets exactly one of five simultaneous registrations through', async () => {
			const answers = await Promise.all(
				Array.from({ length: 5 }, () =>
					register({ name: 'Asha', email: 'race@example.com', password: PASSWORD }),
				),
			)
			const statuses = answers.map(answer => answer.status).sort()

			expect(statuses).toEqual([201, 409, 409, 409, 409])
			expect(await db.user.count()).toBe(1)
			expect(await db.customer.count()).toBe(1)
			// The losers' transactions rolled back whole: no stray session either.
			expect(await db.session.count()).toBe(1)
		})
	})

	// covers: spec 0005 AC-3, AC-4
	describe('sign in refusals', () => {
		beforeEach(async () => {
			await register({ name: 'Asha', email: 'asha@example.com', password: PASSWORD }).expect(201)
		})

		it('answers a wrong password and an unknown email with the same status, code and message', async () => {
			const wrong = await post('/api/v1/auth/login')
				.send({ email: 'asha@example.com', password: 'wrong password!' })
				.expect(401)
			const unknown = await post('/api/v1/auth/login')
				.send({ email: 'nobody@example.com', password: 'wrong password!' })
				.expect(401)

			expect(wrong.body.code).toBe('INVALID_CREDENTIALS')
			expect({ code: unknown.body.code, message: unknown.body.message }).toEqual({
				code: wrong.body.code,
				message: wrong.body.message,
			})
			expect(Object.keys(unknown.body).sort()).toEqual(Object.keys(wrong.body).sort())
		})

		it('creates no session for a refused sign in', async () => {
			await post('/api/v1/auth/login')
				.send({ email: 'asha@example.com', password: 'wrong password!' })
				.expect(401)

			expect(await db.session.count()).toBe(1)
		})

		it('tells a suspended user so only when the password is right', async () => {
			await db.user.update({
				where: { email: 'asha@example.com' },
				data: { status: UserStatus.SUSPENDED },
			})

			const right = await post('/api/v1/auth/login')
				.send({ email: 'asha@example.com', password: PASSWORD })
				.expect(403)
			const wrong = await post('/api/v1/auth/login')
				.send({ email: 'asha@example.com', password: 'wrong password!' })
				.expect(401)

			expect(right.body.code).toBe('ACCOUNT_SUSPENDED')
			expect(wrong.body.code).toBe('INVALID_CREDENTIALS')
		})

		it('accepts a short password at sign in: the 12 character minimum is a register rule only', async () => {
			await createSession(app, { role: 'staff', email: 'sam@example.com', password: 'short' })

			await post('/api/v1/auth/login')
				.send({ email: 'sam@example.com', password: 'short' })
				.expect(200)
		})

		it.each([
			['an empty password', { email: 'asha@example.com', password: '' }],
			['a password of 129 characters', { email: 'asha@example.com', password: 'a'.repeat(129) }],
			['a missing email', { password: PASSWORD }],
			['an extra field', { email: 'asha@example.com', password: PASSWORD, remember: true }],
		])('refuses %s with VALIDATION_FAILED', async (_label, body) => {
			const res = await post('/api/v1/auth/login').send(body).expect(400)

			expect(res.body.code).toBe('VALIDATION_FAILED')
		})
	})

	// covers: spec 0005 AC-7
	describe('the access token guard', () => {
		it('answers 401 for a route that needs a user when no bearer is sent', async () => {
			const res = await get('/api/v1/auth/me').expect(401)

			expect(res.body.code).toBe('UNAUTHORIZED')
		})

		it('answers 401 for a bearer sent without the service key', async () => {
			const { accessToken } = await createSession(app)

			await withBearer(app, accessToken).get('/api/v1/auth/me').expect(401)
		})

		it.each([
			['a bearer that is not a token', 'Bearer not.a.token'],
			['another scheme', 'Basic dXNlcjpwYXNz'],
			['an empty bearer', 'Bearer '],
		])('answers 401 for %s', async (_label, header) => {
			await get('/api/v1/auth/me').set('Authorization', header).expect(401)
		})

		it('stops at once for a revoked session', async () => {
			const { accessToken, sessionId } = await createSession(app)

			await as(accessToken).get('/api/v1/auth/me').expect(200)
			await db.session.update({
				where: { id: sessionId },
				data: { revokedAt: new Date(), revokedReason: 'LOGOUT' },
			})

			await as(accessToken).get('/api/v1/auth/me').expect(401)
		})

		it('stops at once for a session past its idle expiry', async () => {
			const { accessToken, sessionId } = await createSession(app)

			await db.session.update({
				where: { id: sessionId },
				data: { expiresAt: new Date(Date.now() - 1000) },
			})

			await as(accessToken).get('/api/v1/auth/me').expect(401)
		})

		it('stops at once when the user is suspended mid session', async () => {
			const { accessToken, userId } = await createSession(app)

			await as(accessToken).get('/api/v1/auth/me').expect(200)
			await db.user.update({ where: { id: userId }, data: { status: UserStatus.SUSPENDED } })

			await as(accessToken).get('/api/v1/auth/me').expect(401)
		})

		it('refuses a token whose session belongs to another user', async () => {
			const alice = await createSession(app, { role: 'customer' })
			const bob = await createSession(app, { role: 'admin' })
			// A validly signed token that pairs Bob's user id with Alice's session.
			const crossed = await app.get(TokenService).signAccessToken(bob.userId, alice.sessionId)

			await as(crossed.token).get('/api/v1/auth/me').expect(401)
		})

		it('reads the role from the database, so a role change applies on the next request', async () => {
			const { accessToken, userId } = await createSession(app, { role: 'admin' })

			await as(accessToken).get('/api/v1/audit-logs').expect(200)

			const customer = await db.role.findUniqueOrThrow({ where: { name: 'customer' } })

			await db.user.update({ where: { id: userId }, data: { roleId: customer.id } })

			await as(accessToken).get('/api/v1/audit-logs').expect(403)
		})

		it('does not let a missing session row through a token that is otherwise valid', async () => {
			const { accessToken, sessionId } = await createSession(app)

			await db.session.delete({ where: { id: sessionId } })

			await as(accessToken).get('/api/v1/auth/me').expect(401)
		})

		it('keeps health open with no key and no user', async () => {
			await api().get('/api/health').expect(200)
		})

		it('still needs the service key on the anonymous routes', async () => {
			await api()
				.post('/api/v1/auth/login')
				.send({ email: 'asha@example.com', password: PASSWORD })
				.expect(401)
		})
	})

	// covers: spec 0005 AC-12
	describe('the audit log is for admins', () => {
		it.each([
			['customer', 403],
			['staff', 403],
			['admin', 200],
		] as const)('answers a %s with %i', async (role, status) => {
			const { accessToken } = await createSession(app, { role })

			await as(accessToken).get('/api/v1/audit-logs').expect(status)
		})

		it('answers 401 with no user at all', async () => {
			await get('/api/v1/audit-logs').expect(401)
		})

		it('answers a customer with the FORBIDDEN code', async () => {
			const { accessToken } = await createSession(app, { role: 'customer' })
			const res = await as(accessToken).get('/api/v1/audit-logs').expect(403)

			expect(res.body.code).toBe('FORBIDDEN')
		})
	})

	// covers: spec 0005 AC-14
	describe('forwarded headers', () => {
		it('ignores a forwarded address and user agent sent without the service key', async () => {
			// No key: the guard refuses with 401, but the address facts must still never come from the headers.
			// A route that needs no key shows it: health echoes nothing, so check through a rejected register.
			const res = await api()
				.post('/api/v1/auth/register')
				.set('x-forwarded-for', '198.51.100.7')
				.set('x-client-user-agent', 'Forged/1.0')
				.set('x-request-id', 'forged-request-id')
				.send({ name: 'Asha', email: 'asha@example.com', password: PASSWORD })
				.expect(401)

			expect(res.headers['x-request-id']).not.toBe('forged-request-id')
			expect(await db.session.count()).toBe(0)
		})

		it('uses a well formed x-request-id from the Next server and replaces a bad one', async () => {
			const good = await get('/api/health').set('x-request-id', 'req_ABCDEFGH-12')
			const bad = await get('/api/health').set('x-request-id', 'bad id')

			expect(good.headers['x-request-id']).toBe('req_ABCDEFGH-12')
			expect(bad.headers['x-request-id']).toMatch(/^[A-Za-z0-9_-]{8,64}$/)
		})

		it('ignores x-forwarded-for that holds a list, and uses the socket address', async () => {
			await post('/api/v1/auth/register')
				.set('x-forwarded-for', '198.51.100.7, 10.0.0.1')
				.send({ name: 'Asha', email: 'asha@example.com', password: PASSWORD })
				.expect(201)

			const stored = (await db.session.findFirstOrThrow()).ipAddress

			expect(stored).not.toContain('198.51.100.7')
			expect(stored).toMatch(/127\.0\.0\.1|::1/)
		})
	})

	// covers: spec 0005 AC-1 (one transaction: nothing is created when part of it cannot be)
	describe('register when the customer role is missing', () => {
		// The role's grants go first: a role that has permissions cannot be deleted (Restrict).
		const removeCustomerRole = async () => {
			await db.rolePermission.deleteMany({ where: { role: { name: 'customer' } } })
			await db.role.delete({ where: { name: 'customer' } })
		}

		it('answers a plain 500 that hides the cause, and creates no user, customer or session', async () => {
			await removeCustomerRole()

			const answer = await register({
				name: 'Asha',
				email: 'asha@example.com',
				password: PASSWORD,
			}).expect(500)

			expect(answer.body.code).toBe('INTERNAL_ERROR')
			expect(answer.body.message).toBe('Internal Server Error')
			expect(JSON.stringify(answer.body)).not.toContain('db:seed')
			expect(await db.user.count()).toBe(0)
			expect(await db.customer.count()).toBe(0)
			expect(await db.session.count()).toBe(0)
		})

		it('works again as soon as the reference data is back', async () => {
			await removeCustomerRole()
			await register({ name: 'Asha', email: 'asha@example.com', password: PASSWORD }).expect(500)
			await resetDatabase(db)

			await register({ name: 'Asha', email: 'asha@example.com', password: PASSWORD }).expect(201)
		})
	})
})
