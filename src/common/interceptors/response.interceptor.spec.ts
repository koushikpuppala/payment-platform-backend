import type { CallHandler, ExecutionContext } from '@nestjs/common'
import type { Reflector } from '@nestjs/core'
import { lastValueFrom, of } from 'rxjs'
import { ResponseInterceptor } from './response.interceptor.js'

const run = async (data: unknown, message?: string) => {
	const reflector = { getAllAndOverride: () => message } as unknown as Reflector
	const request = { method: 'GET', originalUrl: '/api/v1/notes', requestId: 'req1' }
	const context = {
		switchToHttp: () => ({ getRequest: () => request, getResponse: () => ({ statusCode: 200 }) }),
		getHandler: () => undefined,
		getClass: () => undefined,
	} as unknown as ExecutionContext
	const next = { handle: () => of(data) } as CallHandler

	return lastValueFrom(new ResponseInterceptor(reflector).intercept(context, next))
}

describe('ResponseInterceptor', () => {
	it('wraps an object as result', async () => {
		expect(await run({ id: 1 })).toMatchObject({
			message: 'Data fetched successfully.',
			statusCode: 200,
			endpoint: 'GET /api/v1/notes',
			requestId: 'req1',
			result: { id: 1 },
		})
	})

	it('adds a count for arrays', async () => {
		expect(await run([1, 2, 3])).toMatchObject({ result: [1, 2, 3], count: 3 })
	})

	it('moves paginated data into result and pagination', async () => {
		const pagination = { page: 1, limit: 20, total: 7, totalPages: 1 }

		expect(await run({ data: ['a'], pagination })).toMatchObject({
			result: ['a'],
			count: 7,
			pagination,
		})
	})

	it('leaves result out when nothing is returned', async () => {
		expect(await run(undefined)).not.toHaveProperty('result')
		expect(await run(null)).toMatchObject({ result: null })
	})

	it('uses the @Message text when there is one', async () => {
		expect(await run({}, 'Custom.')).toMatchObject({ message: 'Custom.' })
	})
})
