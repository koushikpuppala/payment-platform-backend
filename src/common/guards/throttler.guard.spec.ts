import type { ExecutionContext } from '@nestjs/common'
import { Reflector } from '@nestjs/core'
import type { ThrottlerLimitDetail, ThrottlerStorage } from '@nestjs/throttler'
import { AppException } from '../errors/appException.js'
import { AppThrottlerGuard } from './throttler.guard.js'

// The stock guard reports a refusal through a protected method; this exposes it for the test.
class TestGuard extends AppThrottlerGuard {
	refuse(context: ExecutionContext, detail: ThrottlerLimitDetail) {
		return this.throwThrottlingException(context, detail)
	}

	trackerFor(request: Record<string, unknown>) {
		return this.getTracker(request)
	}
}

const run = (timeToBlockExpire: number, throttlerName = 'default') => {
	const headers: Record<string, string> = {}
	const response = { setHeader: (name: string, value: string) => (headers[name] = value) }
	const context = { switchToHttp: () => ({ getResponse: () => response }) } as ExecutionContext
	const detail = { timeToBlockExpire, key: throttlerName } as ThrottlerLimitDetail
	const guard = new TestGuard([], {} as ThrottlerStorage, new Reflector())

	return { headers, refusal: guard.refuse(context, detail) }
}

// covers: spec 0003 AC-4 (a 429 carries RATE_LIMITED and a plain Retry-After)
describe('AppThrottlerGuard', () => {
	it('refuses with RATE_LIMITED, which the registry maps to 429', async () => {
		const { refusal } = run(42)

		await expect(refusal).rejects.toBeInstanceOf(AppException)
		await expect(refusal).rejects.toMatchObject({ code: 'RATE_LIMITED', status: 429 })
	})

	it('sends a plain Retry-After in whole seconds, rounded up', async () => {
		const { headers, refusal } = run(41.2)

		await refusal.catch(() => undefined)

		expect(headers).toEqual({ 'Retry-After': '42' })
	})

	it('never sends the stock Retry-After-write header, whichever throttler refused', async () => {
		const { headers, refusal } = run(30, 'write')

		await refusal.catch(() => undefined)

		expect(Object.keys(headers)).toEqual(['Retry-After'])
	})

	it('sends at least one second, even when the block has already run out', async () => {
		for (const expire of [0, -3, 0.2]) {
			const { headers, refusal } = run(expire)

			await refusal.catch(() => undefined)

			expect(headers['Retry-After']).toBe('1')
		}
	})
})

// covers: spec 0005 AC-13, AC-14 (the key a limit counts under is the reduced client address)
describe('AppThrottlerGuard tracker', () => {
	const guard = new TestGuard([], {} as ThrottlerStorage, new Reflector())
	const context = (clientIp: string) => ({ context: { clientIp, userAgent: '', trusted: true } })

	it('counts the client address the trust middleware decided', async () => {
		await expect(guard.trackerFor({ ...context('198.51.100.7'), ip: '10.0.0.1' })).resolves.toBe(
			'198.51.100.7',
		)
	})

	it('counts an IPv6 client by its /64, so one network is one bucket', async () => {
		const a = await guard.trackerFor(context('2001:db8:1:2::a'))
		const b = await guard.trackerFor(context('2001:db8:1:2:ffff::1'))

		expect(a).toBe('2001:db8:1:2::/64')
		expect(b).toBe(a)
	})

	it('counts an IPv4 mapped IPv6 client as its IPv4 address', async () => {
		await expect(guard.trackerFor(context('::ffff:198.51.100.7'))).resolves.toBe('198.51.100.7')
	})

	it('reduces the req.ip fallback the same way when there is no context', async () => {
		await expect(guard.trackerFor({ ip: '2001:db8:9:9::5' })).resolves.toBe('2001:db8:9:9::/64')
		await expect(guard.trackerFor({ ip: '::ffff:10.0.0.2' })).resolves.toBe('10.0.0.2')
	})

	it('falls back to the req.ip when the context holds an empty address', async () => {
		await expect(guard.trackerFor({ ...context(''), ip: '198.51.100.9' })).resolves.toBe(
			'198.51.100.9',
		)
	})

	it('gives an empty key, and does not throw, when nothing is known', async () => {
		await expect(guard.trackerFor({})).resolves.toBe('')
	})
})
