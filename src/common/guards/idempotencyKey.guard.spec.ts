import type { ExecutionContext } from '@nestjs/common'
import { AppException } from '../errors/appException.js'
import { IdempotencyKeyGuard } from './idempotencyKey.guard.js'

const run = (key: string | undefined) => {
	const request = { header: () => key, idempotencyKey: undefined as string | undefined }
	const context = { switchToHttp: () => ({ getRequest: () => request }) } as ExecutionContext

	return { request, result: () => new IdempotencyKeyGuard().canActivate(context) }
}

describe('IdempotencyKeyGuard', () => {
	it('accepts 8 to 64 letters, digits, underscore and hyphen, and keeps the key on the request', () => {
		for (const key of ['abcd1234', 'a_b-C9'.padEnd(8, 'x'), 'k'.repeat(64)]) {
			const { request, result } = run(key)

			expect(result()).toBe(true)
			expect(request.idempotencyKey).toBe(key)
		}
	})

	it('refuses a missing key with IDEMPOTENCY_KEY_REQUIRED', () => {
		expect(run(undefined).result).toThrow(
			expect.objectContaining({ code: 'IDEMPOTENCY_KEY_REQUIRED' }),
		)
	})

	it.each(['short', 'k'.repeat(65), 'has space 123', 'semi;colon1'])(
		'refuses %j with IDEMPOTENCY_KEY_INVALID',
		key => {
			const { result } = run(key)

			expect(result).toThrow(AppException)
			expect(result).toThrow(expect.objectContaining({ code: 'IDEMPOTENCY_KEY_INVALID' }))
		},
	)
})
