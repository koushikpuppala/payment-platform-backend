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
