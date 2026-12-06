import type { INestApplication } from '@nestjs/common'
import { JwtService } from '@nestjs/jwt'
import request from 'supertest'
import { Configuration } from '../src/config/configuration.js'
import { DatabaseService } from '../src/database/database.service.js'
import { UserStatus } from '../src/generated/prisma/client.js'
import type { AccessTokenClaims } from '../src/types/auth.js'
import { createApp } from './app.js'
import { useEnv } from './env.js'
import { createSession, type TestSession, withBearer } from './helpers/signIn.js'
import { TestClock } from './helpers/testClock.js'
import { resetDatabase } from './resetDatabase.js'

const KEY = 'e2e-service-key'
const INVALID = { code: 'INVALID_REFRESH_TOKEN', status: 401 }

type Tokens = {
	accessToken: string
	accessTokenExpiresIn: number
	refreshToken: string | null
	refreshTokenExpiresIn: number
}

describe('Sessions: refresh, reuse and sign out (e2e)', () => {
	const env = useEnv()
	const clock = new TestClock()
	let app: INestApplication
	let db: DatabaseService

	const post = (url: string) => request(app.getHttpServer()).post(url).set('x-api-key', KEY)
	const refresh = (refreshToken: string) => post('/api/v1/auth/refresh').send({ refreshToken })
	const logout = (refreshToken: string) => post('/api/v1/auth/logout').send({ refreshToken })
	const me = (accessToken: string) =>
		withBearer(app, accessToken).get('/api/v1/auth/me').set('x-api-key', KEY)
	const tokensOf = (body: { result: { tokens: Tokens } }) => body.result.tokens
	const sessionRow = (sessionId: string) =>
		db.session.findUniqueOrThrow({ where: { id: sessionId } })
	const customer = () => createSession(app, { role: 'customer' })

	beforeAll(async () => {
		env.set({ API_KEY: KEY })
		app = await createApp({ clock })
		db = app.get(DatabaseService)
	})

	afterAll(async () => {
		env.restore()
		await app.close()
	})

	beforeEach(() => resetDatabase(db))

	// covers: spec 0005 AC-8 (rotation, lifetimes), AC-10 (sign out), AC-11, AC-6, AC-7
	describe('the happy path', () => {
		it('registers, reads me, refreshes, signs out, and the old access token stops working', async () => {
			const created = await post('/api/v1/auth/register')
				.send({ name: 'Asha', email: 'asha@example.com', password: 'correct horse battery' })
				.expect(201)
			const first = tokensOf(created.body)

			await me(first.accessToken).expect(200)

			clock.advanceSeconds(60)

			const refreshed = await refresh(first.refreshToken as string).expect(200)
			const second = tokensOf(refreshed.body)

			expect(second.refreshToken).toMatch(/^[A-Za-z0-9_-]{43}$/)
			expect(second.refreshToken).not.toBe(first.refreshToken)
			expect(second.accessToken).not.toBe(first.accessToken)
			expect(second.accessTokenExpiresIn).toBe(900)
			await me(second.accessToken).expect(200)

			const ended = await logout(second.refreshToken as string).expect(200)

			expect(ended.body).toMatchObject({ result: null, statusCode: 200 })
			await me(second.accessToken).expect(401)
			await refresh(second.refreshToken as string).expect(401)
		})

		it('counts both lifetimes in whole seconds on the backend, and slides the idle expiry forward', async () => {
			const { refreshToken, sessionId } = await customer()

			clock.advanceDays(3)

			const answer = await refresh(refreshToken).expect(200)
			const tokens = tokensOf(answer.body)

			// 7 idle days again from now, and nothing shorter, since the 30 day cap is far away.
			expect(tokens.refreshTokenExpiresIn).toBe(7 * 86_400)
			expect(Number.isInteger(tokens.accessTokenExpiresIn)).toBe(true)
			expect((await sessionRow(sessionId)).expiresAt.getTime()).toBe(
				clock.now().getTime() + 7 * 86_400_000,
			)
		})

		it('keeps only hashes in the database, and moves the old hash to previous on rotation', async () => {
			const { refreshToken, sessionId } = await customer()
			const before = await sessionRow(sessionId)

			const answer = await refresh(refreshToken).expect(200)
			const after = await sessionRow(sessionId)
			const next = tokensOf(answer.body).refreshToken as string

			expect(after.previousRefreshTokenHash).toBe(before.refreshTokenHash)
			expect(after.refreshTokenHash).not.toBe(before.refreshTokenHash)
			expect(after.refreshTokenHash).toMatch(/^[0-9a-f]{64}$/)
			expect(after.refreshTokenHash).not.toBe(next)
			expect(after.rotatedAt).toEqual(clock.now())
			expect(after.lastUsedAt).toEqual(clock.now())
		})
	})

	// covers: spec 0005 AC-8 (one winner of parallel refreshes), AC-9 (grace and reuse)
	describe('a refresh token works once', () => {
		it('lets exactly one of five parallel refreshes rotate and answers the rest from the grace window', async () => {
			const { refreshToken } = await customer()
			const answers = await Promise.all(Array.from({ length: 5 }, () => refresh(refreshToken)))

			expect(answers.map(answer => answer.status)).toEqual([200, 200, 200, 200, 200])

			const issued = answers.map(answer => tokensOf(answer.body).refreshToken)
			const winners = issued.filter(token => token !== null)

			expect(winners).toHaveLength(1)
			// The winner's token is the one that works next.
			await refresh(winners[0] as string).expect(200)
		})

		it('answers the same token again inside 10 seconds with a new access token and refreshToken null', async () => {
			const { refreshToken, sessionId } = await customer()

			const first = await refresh(refreshToken).expect(200)
			const rotated = await sessionRow(sessionId)

			clock.advanceSeconds(10)

			const again = await refresh(refreshToken).expect(200)
			const grace = tokensOf(again.body)
			const after = await sessionRow(sessionId)

			expect(grace.refreshToken).toBeNull()
			expect(grace.accessToken).toEqual(expect.any(String))
			await me(grace.accessToken).expect(200)
			// No rotation: the hash and the idle expiry are exactly what the first refresh left.
			expect(after.refreshTokenHash).toBe(rotated.refreshTokenHash)
			expect(after.previousRefreshTokenHash).toBe(rotated.previousRefreshTokenHash)
			expect(after.expiresAt).toEqual(rotated.expiresAt)
			expect(after.revokedAt).toBeNull()
			// The seconds left come from the session itself.
			expect(grace.refreshTokenExpiresIn).toBe(
				Math.floor((rotated.expiresAt.getTime() - clock.now().getTime()) / 1000),
			)
			// And the token from the first answer still works.
			await refresh(tokensOf(first.body).refreshToken as string).expect(200)
		})

		it('revokes only that session when the old token comes back after the grace window', async () => {
			const first = await customer()
			const bystander = await createSession(app, { role: 'customer', email: 'other@example.com' })
			// A second session of the same user: it must survive.
			const sameUser = await db.session.create({
				data: {
					userId: first.userId,
					refreshTokenHash: 'a'.repeat(64),
					expiresAt: new Date(clock.now().getTime() + 86_400_000),
					createdAt: clock.now(),
				},
			})

			await refresh(first.refreshToken).expect(200)
			clock.advanceSeconds(11)

			const replay = await refresh(first.refreshToken).expect(INVALID.status)

			expect(replay.body.code).toBe(INVALID.code)
			expect((await sessionRow(first.sessionId)).revokedAt).toEqual(clock.now())
			expect((await sessionRow(first.sessionId)).revokedReason).toBe('REUSE_DETECTED')
			expect((await sessionRow(sameUser.id)).revokedAt).toBeNull()
			expect((await sessionRow(bystander.sessionId)).revokedAt).toBeNull()
			await me(bystander.accessToken).expect(200)
		})

		it('also ends the session for the current token after a reuse, since the whole session is revoked', async () => {
			const { refreshToken } = await customer()
			const rotated = tokensOf((await refresh(refreshToken).expect(200)).body)

			clock.advanceSeconds(11)
			await refresh(refreshToken).expect(401)
			await refresh(rotated.refreshToken as string).expect(401)
			await me(rotated.accessToken).expect(401)
		})

		it('treats a token two rotations old as unknown: 401 and nothing is revoked', async () => {
			const { refreshToken, sessionId } = await customer()
			const second = tokensOf((await refresh(refreshToken).expect(200)).body)

			clock.advanceSeconds(30)

			const third = tokensOf((await refresh(second.refreshToken as string).expect(200)).body)

			clock.advanceSeconds(30)
			await refresh(refreshToken).expect(401)

			expect((await sessionRow(sessionId)).revokedAt).toBeNull()
			await refresh(third.refreshToken as string).expect(200)
		})
	})

	// covers: spec 0005 AC-8 (the four refusals look the same), AC-4
	describe('refresh refusals', () => {
		it('answers an unknown token, a revoked session and an idle session with the same code and message', async () => {
			const revoked = await customer()
			const idle = await createSession(app, { role: 'customer', email: 'idle@example.com' })

			await db.session.update({
				where: { id: revoked.sessionId },
				data: { revokedAt: clock.now(), revokedReason: 'LOGOUT' },
			})
			await db.session.update({
				where: { id: idle.sessionId },
				data: { expiresAt: new Date(clock.now().getTime() - 1000) },
			})

			const answers = await Promise.all([
				refresh('this-token-never-existed'),
				refresh(revoked.refreshToken),
				refresh(idle.refreshToken),
			])

			for (const answer of answers) {
				expect(answer.status).toBe(401)
				expect(answer.body.code).toBe(INVALID.code)
			}

			expect(new Set(answers.map(answer => answer.body.message)).size).toBe(1)
		})

		it('refuses a session idle for more than 7 days, even though the 30 day cap is far off', async () => {
			const { refreshToken } = await customer()

			clock.advanceDays(7)
			clock.advanceSeconds(1)

			await refresh(refreshToken).expect(401)
		})

		it('stops a session at its 30 day cap even though it is used every few days', async () => {
			const { refreshToken, sessionId } = await customer()
			let token = refreshToken

			// Days 6, 12, 18 and 24: each refresh slides the 7 day idle expiry forward.
			for (let i = 0; i < 4; i++) {
				clock.advanceDays(6)
				token = tokensOf((await refresh(token).expect(200)).body).refreshToken as string
			}

			// Day 24: the idle expiry would be day 31, but it is capped at created plus 30 days, 6 days away.
			const session = await sessionRow(sessionId)

			expect(session.expiresAt.getTime()).toBe(session.createdAt.getTime() + 30 * 86_400_000)

			clock.advanceDays(6)
			await refresh(token).expect(401)
		})

		it('says 403 and does not rotate for a suspended user, and 401 when the session was also revoked', async () => {
			const { refreshToken, sessionId, userId } = await customer()
			const before = await sessionRow(sessionId)

			await db.user.update({ where: { id: userId }, data: { status: UserStatus.SUSPENDED } })

			const suspended = await refresh(refreshToken).expect(403)

			expect(suspended.body.code).toBe('ACCOUNT_SUSPENDED')
			expect((await sessionRow(sessionId)).refreshTokenHash).toBe(before.refreshTokenHash)

			await db.session.update({
				where: { id: sessionId },
				data: { revokedAt: clock.now(), revokedReason: 'ADMIN' },
			})
			await refresh(refreshToken).expect(401)
		})

		it('also says 403 for a suspended user who replays the previous token inside the grace window', async () => {
			const { refreshToken, userId } = await customer()

			await refresh(refreshToken).expect(200)
			await db.user.update({ where: { id: userId }, data: { status: UserStatus.SUSPENDED } })

			const answer = await refresh(refreshToken).expect(403)

			expect(answer.body.code).toBe('ACCOUNT_SUSPENDED')
		})

		it.each([
			['no body field', {}],
			['an empty token', { refreshToken: '' }],
			['a token that is not text', { refreshToken: 12345 }],
			['a token of 513 characters', { refreshToken: 'a'.repeat(513) }],
			['an extra field', { refreshToken: 'abc', extra: true }],
		])('refuses %s with VALIDATION_FAILED', async (_label, body) => {
			const answer = await post('/api/v1/auth/refresh').send(body).expect(400)

			expect(answer.body.code).toBe('VALIDATION_FAILED')
		})

		it('needs the service key', async () => {
			await request(app.getHttpServer())
				.post('/api/v1/auth/refresh')
				.send({ refreshToken: 'abc' })
				.expect(401)
		})
	})

	// covers: spec 0005 AC-10
	describe('sign out', () => {
		it('always answers 200 with result null, for an unknown token and for one already used', async () => {
			const { refreshToken } = await customer()

			for (const token of ['never-existed', refreshToken, refreshToken]) {
				const answer = await logout(token).expect(200)

				expect(answer.body.result).toBeNull()
			}
		})

		it('ends the session at once: the access token and the refresh token both stop working', async () => {
			const { refreshToken, accessToken, sessionId } = await customer()

			await me(accessToken).expect(200)
			await logout(refreshToken).expect(200)

			expect((await sessionRow(sessionId)).revokedReason).toBe('LOGOUT')
			await me(accessToken).expect(401)
			await refresh(refreshToken).expect(401)
		})

		it('ends the session when it is given the previous token, so logout and refresh are safe in either order', async () => {
			const { refreshToken, sessionId } = await customer()
			const rotated = tokensOf((await refresh(refreshToken).expect(200)).body)

			await logout(refreshToken).expect(200)

			expect((await sessionRow(sessionId)).revokedAt).not.toBeNull()
			await me(rotated.accessToken).expect(401)
			await refresh(rotated.refreshToken as string).expect(401)
		})

		it('ends only its own session and leaves the others alone', async () => {
			const one = await customer()
			const two = await createSession(app, { role: 'customer', email: 'two@example.com' })

			await logout(one.refreshToken).expect(200)

			await me(two.accessToken).expect(200)
		})

		it('keeps the first end time when it is asked twice', async () => {
			const { refreshToken, sessionId } = await customer()

			await logout(refreshToken).expect(200)

			const first = (await sessionRow(sessionId)).revokedAt

			clock.advanceSeconds(120)
			await logout(refreshToken).expect(200)

			expect((await sessionRow(sessionId)).revokedAt).toEqual(first)
		})

		it('leaves the session cleanly ended when a refresh and a sign out arrive together, in any order', async () => {
			const sessions: TestSession[] = []

			for (let i = 0; i < 6; i++)
				sessions.push(await createSession(app, { role: 'customer', email: `race${i}@example.com` }))

			await Promise.all(
				sessions.map((session, index) =>
					index % 2 === 0
						? Promise.all([refresh(session.refreshToken), logout(session.refreshToken)])
						: Promise.all([logout(session.refreshToken), refresh(session.refreshToken)]),
				),
			)

			for (const session of sessions) {
				const row = await sessionRow(session.sessionId)

				expect(row.revokedAt).not.toBeNull()
				expect(row.revokedReason).toBe('LOGOUT')
			}
		})

		it('needs the service key, and validates the body', async () => {
			await request(app.getHttpServer())
				.post('/api/v1/auth/logout')
				.send({ refreshToken: 'a' })
				.expect(401)
			await post('/api/v1/auth/logout').send({}).expect(400)
		})
	})

	// covers: spec 0005 AC-6 (HS256 only, four claims, the Clock owns time), AC-7 (every refusal is a 401 over HTTP)
	describe('access tokens over HTTP', () => {
		const secret = () => app.get(Configuration).jwtAccessSecret
		const jwt = () => app.get(JwtService, { strict: false })
		const seconds = () => Math.floor(clock.now().getTime() / 1000)
		const base64url = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')
		const claimsFor = (session: TestSession, change: object = {}) => ({
			sub: session.userId,
			sid: session.sessionId,
			iat: seconds(),
			exp: seconds() + 900,
			...change,
		})

		it('carries exactly sub, sid, iat and exp, with the session and user it was issued for', async () => {
			const created = await customer()
			const claims = jwt().decode<AccessTokenClaims>(created.accessToken, { complete: true })

			expect(claims.header.alg).toBe('HS256')
			expect(Object.keys(claims.payload).sort()).toEqual(['exp', 'iat', 'sid', 'sub'])
			expect(claims.payload).toMatchObject({ sub: created.userId, sid: created.sessionId })
			expect(claims.payload.exp - claims.payload.iat).toBe(900)
			expect(claims.payload.iat).toBe(seconds())
		})

		it('refuses a token with algorithm none, even with the right claims', async () => {
			const created = await customer()
			const none = `${base64url({ alg: 'none', typ: 'JWT' })}.${base64url(claimsFor(created))}.`

			const answer = await me(none).expect(401)

			expect(answer.body.code).toBe('UNAUTHORIZED')
		})

		it('refuses a token signed with another algorithm, even with the right secret', async () => {
			const created = await customer()
			const other = await jwt().signAsync(claimsFor(created), {
				secret: secret(),
				algorithm: 'HS512',
			})

			await me(other).expect(401)
		})

		it('refuses a token signed with another secret, and one whose signature was cut off', async () => {
			const created = await customer()
			const forged = await jwt().signAsync(claimsFor(created), {
				secret: 'another-secret-another-secret-another-secret',
				algorithm: 'HS256',
			})

			await me(forged).expect(401)
			await me(created.accessToken.split('.').slice(0, 2).join('.')).expect(401)
			await me(`${created.accessToken.slice(0, -4)}AAAA`).expect(401)
		})

		it('refuses a token whose claims were changed after signing', async () => {
			const created = await customer()
			const [header, , signature] = created.accessToken.split('.')
			const swapped = `${header}.${base64url(claimsFor(created, { exp: seconds() + 999_999 }))}.${signature}`

			await me(swapped).expect(401)
		})

		it('refuses a token that is already expired when it is checked', async () => {
			const created = await customer()
			const expired = await jwt().signAsync(
				claimsFor(created, { iat: seconds() - 1000, exp: seconds() - 100 }),
				{
					secret: secret(),
					algorithm: 'HS256',
				},
			)

			await me(expired).expect(401)
		})

		it('lives 15 minutes by the Clock: valid until its last second, refused after, while the session is still good', async () => {
			const created = await customer()

			clock.advanceSeconds(899)
			await me(created.accessToken).expect(200)

			clock.advanceSeconds(2)
			await me(created.accessToken).expect(401)

			// The session itself is fine: a refresh gives a new access token that works at once.
			const renewed = tokensOf((await refresh(created.refreshToken).expect(200)).body)

			await me(renewed.accessToken).expect(200)
			expect((await sessionRow(created.sessionId)).revokedAt).toBeNull()
		})

		it('stops working for a session that passed its idle expiry, though the token itself is still in date', async () => {
			const created = await customer()

			await db.session.update({
				where: { id: created.sessionId },
				data: { expiresAt: new Date(clock.now().getTime() + 1_000) },
			})
			await me(created.accessToken).expect(200)

			clock.advanceSeconds(2)
			await me(created.accessToken).expect(401)
		})
	})
})
