import type { TokenService } from '../../common/auth/token.service.js'
import type { Clock } from '../../common/clock/clock.js'
import type { LoggerService } from '../../common/logger/logger.service.js'
import type { Configuration } from '../../config/configuration.js'
import type { DatabaseService } from '../../database/database.service.js'
import type { Prisma } from '../../generated/prisma/client.js'
import type { AuditLogService } from '../auditLog/auditLog.service.js'
import { SessionService } from './session.service.js'

const DAY = 86_400_000
const NOW = new Date('2026-12-05T10:00:00.000Z')

const tokens = {
	createRefreshToken: vi.fn(() => ({ token: 'plain-refresh-token', hash: 'a'.repeat(64) })),
	signAccessToken: vi.fn(async () => ({ token: 'signed.access.token', expiresIn: 900 })),
}

const service = (config: Partial<Configuration> = {}) =>
	new SessionService(
		{
			sessionIdleDays: 7,
			sessionMaxDays: 30,
			refreshReuseGraceSeconds: 10,
			...config,
		} as Configuration,
		tokens as unknown as TokenService,
		{} as DatabaseService,
		{ now: () => NOW } as unknown as Clock,
		{ info: vi.fn(), warn: vi.fn() } as unknown as LoggerService,
		{ recordInTransaction: vi.fn(), announce: vi.fn() } as unknown as AuditLogService,
	)

const clientFor = () => {
	const create = vi.fn(async () => ({ id: 'session-9' }))

	return { create, client: { session: { create } } as unknown as Prisma.TransactionClient }
}

// covers: spec 0005 AC-8 (idle expiry and the 30 day cap, computed in code from the Clock)
describe('SessionService.expiryFor', () => {
	it('is the idle days from now for a fresh session', () => {
		expect(service().expiryFor(NOW, NOW)).toEqual(new Date(NOW.getTime() + 7 * DAY))
	})

	it('slides forward with use: a session made 3 days ago, used now, lives 7 days from now', () => {
		const created = new Date(NOW.getTime() - 3 * DAY)

		expect(service().expiryFor(created, NOW)).toEqual(new Date(NOW.getTime() + 7 * DAY))
	})

	it('never goes past the creation time plus the cap, even when idle days would', () => {
		const created = new Date(NOW.getTime() - 25 * DAY)

		expect(service().expiryFor(created, NOW)).toEqual(new Date(created.getTime() + 30 * DAY))
	})

	it('meets the cap exactly when idle days and the cap agree', () => {
		const created = new Date(NOW.getTime() - 23 * DAY)

		expect(service().expiryFor(created, NOW)).toEqual(new Date(NOW.getTime() + 7 * DAY))
	})

	it('is already in the past for a session older than the cap', () => {
		const created = new Date(NOW.getTime() - 40 * DAY)

		expect(service().expiryFor(created, NOW).getTime()).toBeLessThan(NOW.getTime())
	})

	it('follows the settings, so tests and deployments can shorten them', () => {
		expect(service({ sessionIdleDays: 1, sessionMaxDays: 2 }).expiryFor(NOW, NOW)).toEqual(
			new Date(NOW.getTime() + DAY),
		)
		expect(service({ sessionIdleDays: 5, sessionMaxDays: 2 }).expiryFor(NOW, NOW)).toEqual(
			new Date(NOW.getTime() + 2 * DAY),
		)
	})
})

// covers: spec 0005 AC-3, AC-17 (lifetimes are whole seconds counted on the backend)
describe('SessionService.secondsUntil', () => {
	const at = (ms: number) => new Date(NOW.getTime() + ms)

	it('counts whole seconds', () => {
		expect(service().secondsUntil(at(900_000), NOW)).toBe(900)
	})

	it('rounds down, so a cookie never outlives the session', () => {
		expect(service().secondsUntil(at(1_999), NOW)).toBe(1)
		expect(service().secondsUntil(at(999), NOW)).toBe(0)
	})

	it('is never negative for a time already past', () => {
		expect(service().secondsUntil(at(-5_000), NOW)).toBe(0)
	})
})

// covers: spec 0005 AC-3, AC-5, AC-14 (what a new session row holds)
describe('SessionService.create', () => {
	const info = { clientIp: '198.51.100.7', userAgent: 'Browser/1.0', trusted: true }

	it('stores only the hash of the refresh token and hands back the plain one once', async () => {
		const { create, client } = clientFor()
		const made = await service().create(client, 'user-1', info, NOW)
		const data = (create.mock.calls[0] as unknown as [{ data: Record<string, unknown> }])[0].data

		expect(data.refreshTokenHash).toBe('a'.repeat(64))
		expect(JSON.stringify(data)).not.toContain('plain-refresh-token')
		expect(made).toEqual({
			id: 'session-9',
			expiresAt: new Date(NOW.getTime() + 7 * DAY),
			refreshToken: 'plain-refresh-token',
		})
	})

	it('writes every time from the Clock value it was given', async () => {
		const { create, client } = clientFor()

		await service().create(client, 'user-1', info, NOW)

		expect((create.mock.calls[0] as unknown as [{ data: object }])[0].data).toMatchObject({
			userId: 'user-1',
			createdAt: NOW,
			lastUsedAt: NOW,
			expiresAt: new Date(NOW.getTime() + 7 * DAY),
			ipAddress: '198.51.100.7',
			userAgent: 'Browser/1.0',
		})
	})

	it('cuts a long user agent to 255 characters, and keeps a 255 character one whole', async () => {
		const { create, client } = clientFor()

		await service().create(client, 'u', { ...info, userAgent: 'a'.repeat(600) }, NOW)
		await service().create(client, 'u', { ...info, userAgent: 'b'.repeat(255) }, NOW)

		const agents = create.mock.calls.map(
			call => (call as unknown as [{ data: { userAgent: string } }])[0].data.userAgent,
		)

		expect(agents.map(agent => agent.length)).toEqual([255, 255])
	})

	it('stores null, not an empty string, when the address or user agent is unknown', async () => {
		const { create, client } = clientFor()

		await service().create(client, 'u', { clientIp: '', userAgent: '', trusted: false }, NOW)

		expect((create.mock.calls[0] as unknown as [{ data: object }])[0].data).toMatchObject({
			ipAddress: null,
			userAgent: null,
		})
	})
})

describe('SessionService.issueTokens', () => {
	it('signs the access token for the session and counts both lifetimes in seconds', async () => {
		const result = await service().issueTokens(
			'user-1',
			{ id: 'session-1', expiresAt: new Date(NOW.getTime() + 604_800_000), refreshToken: 'r' },
			NOW,
		)

		expect(tokens.signAccessToken).toHaveBeenCalledWith('user-1', 'session-1')
		expect(result).toEqual({
			accessToken: 'signed.access.token',
			accessTokenExpiresIn: 900,
			refreshToken: 'r',
			refreshTokenExpiresIn: 604_800,
		})
	})

	it('passes a null refresh token through: that is the grace answer of AC-9', async () => {
		const result = await service().issueTokens(
			'user-1',
			{ id: 'session-1', expiresAt: new Date(NOW.getTime() + 10_000), refreshToken: null },
			NOW,
		)

		expect(result.refreshToken).toBeNull()
		expect(result.refreshTokenExpiresIn).toBe(10)
	})
})
