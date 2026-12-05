import {
	type ArgumentsHost,
	BadRequestException,
	MethodNotAllowedException,
	NotFoundException,
} from '@nestjs/common'
import { AppException } from '../errors/appException.js'
import type { LoggerService } from '../logger/logger.service.js'
import { GlobalExceptionFilter } from './globalException.filter.js'

const catchWith = (exception: unknown, headers: Record<string, string> = {}) => {
	const logger = { error: vi.fn(), warn: vi.fn() } as unknown as LoggerService
	const json = vi.fn()
	const status = vi.fn(() => ({ json }))
	const setHeader = vi.fn()
	const host = {
		switchToHttp: () => ({
			getRequest: () => ({ method: 'GET', originalUrl: '/api/v1/notes', requestId: 'req1' }),
			getResponse: () => ({ status, setHeader, getHeader: (name: string) => headers[name] }),
		}),
	} as unknown as ArgumentsHost

	new GlobalExceptionFilter(logger).catch(exception, host)

	return { status, body: json.mock.calls[0]?.[0], logger, setHeader }
}

describe('GlobalExceptionFilter', () => {
	it('keeps the message of an HttpException and gives it the registry code for its status', () => {
		const { status, body } = catchWith(new NotFoundException('Note not found.'))

		expect(status).toHaveBeenCalledWith(404)
		expect(body).toMatchObject({
			message: 'Note not found.',
			error: true,
			code: 'NOT_FOUND',
			statusCode: 404,
		})
	})

	it('joins validation messages into one line', () => {
		const { body } = catchWith(
			new BadRequestException(['title must be a string', 'title is too long']),
		)

		expect(body).toMatchObject({
			message: 'title must be a string, title is too long',
			code: 'BAD_REQUEST',
		})
	})

	it('answers an AppException with its own code, its registry status and its field list', () => {
		const errors = [{ field: 'items.0.amount', message: 'amount must not be less than 1' }]
		const { status, body } = catchWith(
			new AppException('VALIDATION_FAILED', 'amount must not be less than 1', errors),
		)

		expect(status).toHaveBeenCalledWith(400)
		expect(body).toMatchObject({ code: 'VALIDATION_FAILED', statusCode: 400, errors })
	})

	it('has no errors key when the exception brings no field list', () => {
		expect(catchWith(new AppException('NOT_FOUND', 'x')).body).not.toHaveProperty('errors')
	})

	it('answers a status with no registry code as BAD_REQUEST (4xx) with the status of that code', () => {
		const { status, body } = catchWith(new MethodNotAllowedException())

		expect(status).toHaveBeenCalledWith(400)
		expect(body).toMatchObject({ code: 'BAD_REQUEST', statusCode: 400 })
	})

	it('hides the text of an unexpected error and uses INTERNAL_ERROR', () => {
		const { status, body, logger } = catchWith(new Error('relation "notes" does not exist'))

		expect(status).toHaveBeenCalledWith(500)
		expect(body).toMatchObject({
			message: 'Internal Server Error',
			code: 'INTERNAL_ERROR',
			statusCode: 500,
		})
		expect(logger.error).toHaveBeenCalled()
	})

	it('hides the text of an AppException with a 5xx code too', () => {
		const { body } = catchWith(new AppException('INTERNAL_ERROR', 'SELECT * FROM secrets failed'))

		expect(body.message).toBe('Internal Server Error')
	})

	it('answers 503 SERVICE_UNAVAILABLE with Retry-After when the database cannot be reached', () => {
		const { status, body, setHeader } = catchWith({ code: 'P1001' })

		expect(status).toHaveBeenCalledWith(503)
		expect(body).toMatchObject({ code: 'SERVICE_UNAVAILABLE', statusCode: 503 })
		expect(setHeader).toHaveBeenCalledWith('Retry-After', '30')
	})

	it('adds a Retry-After to a 429, but keeps the one the guard already set', () => {
		expect(catchWith(new AppException('RATE_LIMITED', 'x')).setHeader).toHaveBeenCalledWith(
			'Retry-After',
			'60',
		)
		expect(
			catchWith(new AppException('RATE_LIMITED', 'x'), { 'Retry-After': '12' }).setHeader,
		).not.toHaveBeenCalled()
	})
})
