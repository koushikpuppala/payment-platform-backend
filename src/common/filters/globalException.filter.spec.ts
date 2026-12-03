import { type ArgumentsHost, BadRequestException, NotFoundException } from '@nestjs/common'
import type { LoggerService } from '../logger/logger.service.js'
import { GlobalExceptionFilter } from './globalException.filter.js'

const catchWith = (exception: unknown) => {
	const logger = { error: vi.fn(), warn: vi.fn() } as unknown as LoggerService
	const json = vi.fn()
	const status = vi.fn(() => ({ json }))
	const host = {
		switchToHttp: () => ({
			getRequest: () => ({ method: 'GET', originalUrl: '/api/v1/notes', requestId: 'req1' }),
			getResponse: () => ({ status, setHeader: vi.fn() }),
		}),
	} as unknown as ArgumentsHost

	new GlobalExceptionFilter(logger).catch(exception, host)

	return { status, body: json.mock.calls[0]?.[0], logger }
}

describe('GlobalExceptionFilter', () => {
	it('keeps the status and message of an HttpException', () => {
		const { status, body } = catchWith(new NotFoundException('Note not found.'))

		expect(status).toHaveBeenCalledWith(404)
		expect(body).toMatchObject({ message: 'Note not found.', error: true, statusCode: 404 })
	})

	it('joins validation messages into one line', () => {
		const { body } = catchWith(
			new BadRequestException(['title must be a string', 'title is too long']),
		)

		expect(body.message).toBe('title must be a string, title is too long')
	})

	it('hides the text of an unexpected error', () => {
		const { status, body, logger } = catchWith(new Error('relation "notes" does not exist'))

		expect(status).toHaveBeenCalledWith(500)
		expect(body.message).toBe('Internal Server Error')
		expect(logger.error).toHaveBeenCalled()
	})

	it('answers 503 when the database cannot be reached', () => {
		expect(catchWith({ code: 'P1001' }).status).toHaveBeenCalledWith(503)
	})
})
