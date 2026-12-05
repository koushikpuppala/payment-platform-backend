import type { Request } from 'express'
import { buildErrorBody } from './errorBody.js'
import { ERROR_CODES } from './errorCodes.js'

const request = {
	method: 'GET',
	originalUrl: '/api/v1/audit-logs?limit=500',
	requestId: 'req_123',
} as Request

// covers: spec 0003 AC-4 (one error body, status from the registry)
describe('buildErrorBody', () => {
	afterEach(() => {
		vi.useRealTimers()
	})

	it('has error true, the code, the registry status and the standard envelope fields', () => {
		vi.useFakeTimers({ now: new Date('2026-12-05T10:00:00.000Z') })

		expect(buildErrorBody(request, 'NOT_FOUND', 'Nothing here.')).toEqual({
			message: 'Nothing here.',
			error: true,
			code: 'NOT_FOUND',
			statusCode: ERROR_CODES.NOT_FOUND.status,
			timestamp: '2026-12-05T10:00:00.000Z',
			endpoint: 'GET /api/v1/audit-logs?limit=500',
			requestId: 'req_123',
		})
	})

	it('takes the status from the registry for every code it is given', () => {
		for (const code of Object.keys(ERROR_CODES) as (keyof typeof ERROR_CODES)[])
			expect(buildErrorBody(request, code, 'x').statusCode).toBe(ERROR_CODES[code].status)
	})

	it('adds the field errors, in order, only when there are some', () => {
		const errors = [
			{ field: 'limit', message: 'limit must not be greater than 100' },
			{ field: 'page', message: 'page must be an integer' },
		]

		expect(buildErrorBody(request, 'VALIDATION_FAILED', 'bad', errors).errors).toEqual(errors)
		expect(buildErrorBody(request, 'VALIDATION_FAILED', 'bad')).not.toHaveProperty('errors')
	})
})
