import { createHash } from 'node:crypto'
import { JwtService } from '@nestjs/jwt'
import type { Clock } from '../clock/clock.js'
import type { Configuration } from '../../config/configuration.js'
import { TokenService } from './token.service.js'

const SECRET = 'unit-test-access-secret-0123456789abcdef'
const START = new Date('2026-12-05T10:00:00.000Z')

// A clock the test can move.
const makeClock = () => {
	let current = START.getTime()

	return {
		clock: { now: () => new Date(current) } as Clock,
		advance: (seconds: number) => {
			current += seconds * 1000
		},
	}
}

const setup = (overrides: Partial<Configuration> = {}) => {
	const { clock, advance } = makeClock()
	const config = {
		jwtAccessSecret: SECRET,
		accessTokenTtlSeconds: 900,
		...overrides,
	} as Configuration
	const jwt = new JwtService()

	return { service: new TokenService(jwt, config, clock), jwt, advance }
}

const base64url = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')

// covers: spec 0005 AC-6 (HS256, 15 minutes, four claims, Clock owned time, refusals)
describe('TokenService access tokens', () => {
	it('signs HS256 with exactly sub, sid, iat and exp, all from the clock', async () => {
		const { service, jwt } = setup()
		const issued = await service.signAccessToken('user-1', 'session-1')
		const decoded = jwt.decode(issued.token, { complete: true })
		const seconds = START.getTime() / 1000

		expect(decoded.header.alg).toBe('HS256')
		expect(decoded.payload).toEqual({
			sub: 'user-1',
			sid: 'session-1',
			iat: seconds,
			exp: seconds + 900,
		})
		expect(issued.expiresIn).toBe(900)
	})

	it('reads the lifetime from the setting', async () => {
		const { service } = setup({ accessTokenTtlSeconds: 60 })

		await expect(service.signAccessToken('u', 's')).resolves.toMatchObject({ expiresIn: 60 })
	})

	it('verifies its own token and returns the claims', async () => {
		const { service } = setup()
		const { token } = await service.signAccessToken('user-1', 'session-1')

		await expect(service.verifyAccessToken(token)).resolves.toMatchObject({
			sub: 'user-1',
			sid: 'session-1',
		})
	})

	it('refuses an expired token when the clock moves past exp, and accepts it just before', async () => {
		const { service, advance } = setup()
		const { token } = await service.signAccessToken('user-1', 'session-1')

		advance(899)
		await expect(service.verifyAccessToken(token)).resolves.not.toBeNull()

		advance(2)
		await expect(service.verifyAccessToken(token)).resolves.toBeNull()
	})

	it('refuses a wrong signature', async () => {
		const { service, jwt } = setup()
		const forged = await jwt.signAsync(
			{ sub: 'u', sid: 's', iat: START.getTime() / 1000, exp: START.getTime() / 1000 + 900 },
			{ secret: 'another-secret-another-secret-another-secret', algorithm: 'HS256' },
		)

		await expect(service.verifyAccessToken(forged)).resolves.toBeNull()
	})

	it('refuses a token that is signed with another algorithm, even with the right secret', async () => {
		const { service, jwt } = setup()
		const seconds = START.getTime() / 1000
		const other = await jwt.signAsync(
			{ sub: 'u', sid: 's', iat: seconds, exp: seconds + 900 },
			{ secret: SECRET, algorithm: 'HS512' },
		)

		await expect(service.verifyAccessToken(other)).resolves.toBeNull()
	})

	it('refuses algorithm none', async () => {
		const { service } = setup()
		const seconds = START.getTime() / 1000
		const none = `${base64url({ alg: 'none', typ: 'JWT' })}.${base64url({ sub: 'u', sid: 's', iat: seconds, exp: seconds + 900 })}.`

		await expect(service.verifyAccessToken(none)).resolves.toBeNull()
	})

	it('refuses a validly signed token whose payload is plain text and not an object', async () => {
		const { service, jwt } = setup()
		const text = await jwt.signAsync('just some text', { secret: SECRET })

		await expect(service.verifyAccessToken(text)).resolves.toBeNull()
	})

	it.each([
		['a number as the user id', { sub: 5, sid: 's' }],
		['a number as the session id', { sub: 'u', sid: 5 }],
	])('refuses claims with %s', async (_label, partial) => {
		const { service, jwt } = setup()
		const seconds = START.getTime() / 1000
		const forged = await jwt.signAsync(
			{ iat: seconds, exp: seconds + 900, ...partial },
			{ secret: SECRET, algorithm: 'HS256' },
		)

		await expect(service.verifyAccessToken(forged)).resolves.toBeNull()
	})

	it('refuses claims of the wrong shape, and anything that is not a token', async () => {
		const { service, jwt } = setup()
		const seconds = START.getTime() / 1000
		const noSession = await jwt.signAsync(
			{ sub: 'u', iat: seconds, exp: seconds + 900 },
			{ secret: SECRET, algorithm: 'HS256' },
		)

		await expect(service.verifyAccessToken(noSession)).resolves.toBeNull()
		await expect(service.verifyAccessToken('')).resolves.toBeNull()
		await expect(service.verifyAccessToken('a.b.c')).resolves.toBeNull()
	})
})

// covers: spec 0005 AC-5 (a refresh token is stored only as its SHA 256 hash)
describe('TokenService refresh tokens', () => {
	it('makes 32 random bytes as base64url, with the SHA 256 hash of the token', () => {
		const { service } = setup()
		const { token, hash } = service.createRefreshToken()

		expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/)
		expect(Buffer.from(token, 'base64url')).toHaveLength(32)
		expect(hash).toBe(createHash('sha256').update(token).digest('hex'))
		expect(hash).not.toContain(token)
	})

	it('never repeats a token', () => {
		const { service } = setup()
		const tokens = new Set(Array.from({ length: 50 }, () => service.createRefreshToken().token))

		expect(tokens.size).toBe(50)
	})

	it('hashes a presented token the same way every time', () => {
		const { service } = setup()

		expect(service.hashRefreshToken('abc')).toBe(service.hashRefreshToken('abc'))
		expect(service.hashRefreshToken('abc')).not.toBe(service.hashRefreshToken('abd'))
	})
})
