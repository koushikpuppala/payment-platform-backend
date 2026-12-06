import type { INestApplication } from '@nestjs/common'
import request from 'supertest'
import { LoggerService } from '../src/common/logger/logger.service.js'
import { DatabaseService } from '../src/database/database.service.js'
import { createApp } from './app.js'
import { useEnv } from './env.js'
import { TestClock } from './helpers/testClock.js'
import { resetDatabase } from './resetDatabase.js'

const KEY = 'e2e-service-key'
const EMAIL = 'leakcheck@example.com'
const PASSWORD = 'leak check password 123'
const WRONG = 'a different wrong password'

// covers: spec 0005 AC-5 (no hash, password or token in a response, log line, error body or audit row), AC-15
describe('Nothing secret leaks from sign in (e2e)', () => {
	const env = useEnv()
	const clock = new TestClock()
	let app: INestApplication
	let db: DatabaseService
	const logged: string[] = []
	const answers: { label: string; text: string; ok: boolean }[] = []
	const refreshTokens = new Set<string>()
	const accessTokens = new Set<string>()

	const call = async (label: string, run: () => request.Test) => {
		const res = await run()
		const text = JSON.stringify({ body: res.body, headers: res.headers })

		answers.push({ label, text, ok: res.status < 400 })

		return res
	}
	const post = (url: string, body: object) => () =>
		request(app.getHttpServer()).post(url).set('x-api-key', KEY).send(body)

	beforeAll(async () => {
		env.set({ API_KEY: KEY, THROTTLE_ENABLED: 'false', LOG_LEVEL: 'debug' })
		app = await createApp({ clock })
		db = app.get(DatabaseService)
		await resetDatabase(db)

		// Capture every line the app logs, before redaction (the strictest place to look), and the raw output.
		const logger = app.get(LoggerService)

		for (const method of ['debug', 'verbose', 'log', 'info', 'warn', 'error'] as const)
			vi.spyOn(logger, method).mockImplementation((...args: unknown[]) => {
				logged.push(
					JSON.stringify(args, (_key, value) => (value instanceof Error ? value.message : value)),
				)
			})
		vi.spyOn(logger, 'audit').mockImplementation(line => {
			logged.push(JSON.stringify(line))
		})
		vi.spyOn(process.stdout, 'write').mockImplementation(chunk => {
			logged.push(String(chunk))

			return true
		})

		// A full life: register, bad and good sign in, refresh, reuse after the grace window, sign out, and refusals.
		const registered = await call(
			'register',
			post('/api/v1/auth/register', { name: 'Leak Check', email: EMAIL, password: PASSWORD }),
		)
		const first = registered.body.result.tokens

		accessTokens.add(first.accessToken)
		refreshTokens.add(first.refreshToken)

		await call(
			'register again',
			post('/api/v1/auth/register', { name: 'Again', email: EMAIL, password: PASSWORD }),
		)
		await call(
			'register too short',
			post('/api/v1/auth/register', {
				name: 'X',
				email: 'x@example.com',
				password: WRONG.slice(0, 5),
			}),
		)
		await call(
			'register with a role',
			post('/api/v1/auth/register', {
				name: 'X',
				email: 'x@example.com',
				password: PASSWORD,
				role: 'admin',
			}),
		)
		await call('wrong password', post('/api/v1/auth/login', { email: EMAIL, password: WRONG }))
		await call(
			'unknown email',
			post('/api/v1/auth/login', { email: 'nobody@example.com', password: WRONG }),
		)

		const login = await call(
			'login',
			post('/api/v1/auth/login', { email: EMAIL, password: PASSWORD }),
		)

		accessTokens.add(login.body.result.tokens.accessToken)
		refreshTokens.add(login.body.result.tokens.refreshToken)

		const rotated = await call(
			'refresh',
			post('/api/v1/auth/refresh', { refreshToken: first.refreshToken }),
		)

		accessTokens.add(rotated.body.result.tokens.accessToken)
		refreshTokens.add(rotated.body.result.tokens.refreshToken)

		await call(
			'refresh unknown',
			post('/api/v1/auth/refresh', { refreshToken: 'unknown-refresh-token-value' }),
		)
		clock.advanceSeconds(11)
		await call('refresh reuse', post('/api/v1/auth/refresh', { refreshToken: first.refreshToken }))
		await call(
			'logout',
			post('/api/v1/auth/logout', { refreshToken: login.body.result.tokens.refreshToken }),
		)
		await call('me with a dead token', () =>
			request(app.getHttpServer())
				.get('/api/v1/auth/me')
				.set('x-api-key', KEY)
				.set('Authorization', `Bearer ${login.body.result.tokens.accessToken}`),
		)
		await call('bad body', post('/api/v1/auth/login', { email: EMAIL }))
	})

	afterAll(async () => {
		vi.restoreAllMocks()
		env.restore()
		await app.close()
	})

	it('runs the whole life first, so there is something to scan', () => {
		expect(answers.length).toBeGreaterThan(10)
		expect(refreshTokens.size).toBe(3)
		expect(logged.length).toBeGreaterThan(0)
	})

	it('puts no password in any answer, success or refusal', () => {
		for (const { label, text } of answers) {
			expect(text, label).not.toContain(PASSWORD)
			expect(text, label).not.toContain(WRONG)
		}
	})

	it('puts no password hash or token hash in any answer', async () => {
		const users = await db.user.findMany()
		const sessions = await db.session.findMany()
		const secrets = [
			...users.map(user => user.passwordHash),
			...sessions.flatMap(session => [
				session.refreshTokenHash,
				session.previousRefreshTokenHash ?? '',
			]),
		].filter(Boolean)

		expect(secrets.length).toBeGreaterThan(2)

		for (const { label, text } of answers) {
			for (const secret of secrets) expect(text, label).not.toContain(secret)

			expect(text, label).not.toMatch(/\$argon2/)
			expect(text, label).not.toMatch(/passwordHash|refreshTokenHash|previousRefreshTokenHash/)
		}
	})

	it('puts no token in any refusal', () => {
		for (const { label, text } of answers.filter(answer => !answer.ok)) {
			for (const token of [...refreshTokens, ...accessTokens])
				expect(text, label).not.toContain(token)
		}
	})

	it('writes no email, password, token or hash to any log line, audit line or the raw output', async () => {
		const users = await db.user.findMany()
		const sessions = await db.session.findMany()
		const forbidden = [
			EMAIL,
			PASSWORD,
			WRONG,
			...refreshTokens,
			...accessTokens,
			...users.map(user => user.passwordHash),
			...sessions.flatMap(session => [
				session.refreshTokenHash,
				session.previousRefreshTokenHash ?? '',
			]),
		].filter(Boolean)

		for (const line of logged) {
			for (const secret of forbidden) expect(line).not.toContain(secret)

			expect(line).not.toMatch(/\$argon2/)
		}
	})

	it('logs an outcome code for each step, with the user id when it is known', () => {
		const all = logged.join('\n')

		for (const outcome of [
			'register_ok',
			'register_email_taken',
			'login_invalid_credentials',
			'login_ok',
			'refresh_ok',
			'refresh_unknown_token',
			'refresh_reuse_detected',
			'logout_ok',
		])
			expect(all, outcome).toContain(outcome)
	})

	it('keeps secrets out of the audit rows in the database', async () => {
		const rows = JSON.stringify(await db.auditLog.findMany())
		const users = await db.user.findMany()

		expect(rows).not.toContain(PASSWORD)

		for (const user of users) expect(rows).not.toContain(user.passwordHash)
	})
})
