import type { NextFunction, Request, Response } from 'express'
import { bodyParserErrorHandler } from './bodyParserError.middleware.js'

const run = (error: unknown) => {
	const req = { method: 'POST', originalUrl: '/api/v1/things', requestId: 'req_9' } as Request
	const json = vi.fn()
	const status = vi.fn(() => ({ json }))
	const res = { status } as unknown as Response
	const next = vi.fn() as unknown as NextFunction & ReturnType<typeof vi.fn>

	bodyParserErrorHandler(error, req, res, next)

	return { json, status, next }
}

// covers: spec 0003 AC-4 (the body parser answers with the standard error body, not an HTML page)
describe('bodyParserErrorHandler', () => {
	it.each([
		['entity.too.large', 413, 'PAYLOAD_TOO_LARGE'],
		['entity.parse.failed', 400, 'BAD_REQUEST'],
		['encoding.unsupported', 415, 'UNSUPPORTED_MEDIA_TYPE'],
		['charset.unsupported', 415, 'UNSUPPORTED_MEDIA_TYPE'],
	])('turns %s into %i with the code %s', (type, status, code) => {
		const result = run(Object.assign(new Error('parser said no'), { type }))

		expect(result.status).toHaveBeenCalledWith(status)
		expect(result.json).toHaveBeenCalledWith(
			expect.objectContaining({
				error: true,
				code,
				statusCode: status,
				endpoint: 'POST /api/v1/things',
				requestId: 'req_9',
			}),
		)
		expect(result.next).not.toHaveBeenCalled()
	})

	it('never shows the parser message to the client', () => {
		const result = run(
			Object.assign(new Error('Unexpected token < in JSON at position 0'), {
				type: 'entity.parse.failed',
			}),
		)
		const body = result.json.mock.calls[0]?.[0] as { message: string }

		expect(body.message).toBe('The request body is not valid JSON.')
	})

	it('passes an error it does not know to the next handler untouched', () => {
		const error = Object.assign(new Error('boom'), { type: 'something.else' })
		const result = run(error)

		expect(result.next).toHaveBeenCalledWith(error)
		expect(result.status).not.toHaveBeenCalled()
	})

	it('passes on an error with no type, a string and null', () => {
		for (const error of [new Error('plain'), 'text', null, undefined]) {
			const result = run(error)

			expect(result.next).toHaveBeenCalledWith(error)
			expect(result.status).not.toHaveBeenCalled()
		}
	})
})
