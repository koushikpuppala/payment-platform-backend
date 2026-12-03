import {
	type ArgumentsHost,
	Catch,
	type ExceptionFilter,
	HttpException,
	HttpStatus,
} from '@nestjs/common'
import type { Request, Response } from 'express'
import { isDatabaseUnavailableError } from '../../database/databaseErrors.js'
import type { ApiResponse } from '../../types/api.js'
import { LoggerService } from '../logger/logger.service.js'

const UNAVAILABLE_MESSAGE = 'Service temporarily unavailable. Please try again shortly.'

/** Turns every error into the same JSON shape as a success response, and logs it. */
@Catch()
export class GlobalExceptionFilter implements ExceptionFilter {
	constructor(private readonly logger: LoggerService) {}

	catch(exception: unknown, host: ArgumentsHost) {
		const http = host.switchToHttp()
		const request = http.getRequest<Request>()
		const response = http.getResponse<Response>()

		const unavailable = isDatabaseUnavailableError(exception)
		const status = unavailable
			? HttpStatus.SERVICE_UNAVAILABLE
			: exception instanceof HttpException
				? exception.getStatus()
				: HttpStatus.INTERNAL_SERVER_ERROR

		const message = this.messageOf(exception)
		const meta = { status, method: request.method, path: request.originalUrl }

		// A 5xx is our fault: log it as an error with the stack. A 4xx is the client's: a warning is enough.
		if (status >= 500)
			this.logger.error(
				message,
				exception instanceof Error ? exception : undefined,
				'GlobalExceptionFilter',
				meta,
			)
		else this.logger.warn(message, 'GlobalExceptionFilter', meta)

		const body: ApiResponse<undefined> = {
			// Never show a client the text of a 5xx: it may name tables or file paths.
			message: unavailable
				? UNAVAILABLE_MESSAGE
				: status >= 500
					? 'Internal Server Error'
					: message,
			error: true,
			statusCode: status,
			timestamp: new Date().toISOString(),
			endpoint: `${request.method} ${request.originalUrl}`,
			requestId: request.requestId,
		}

		if (unavailable) response.setHeader('Retry-After', '30')

		response.status(status).json(body)
	}

	// ValidationPipe errors arrive as a list of messages; join them into one line.
	private messageOf(exception: unknown): string {
		if (exception instanceof HttpException) {
			const body = exception.getResponse()

			if (typeof body === 'string') return body

			if (typeof body === 'object' && body !== null && 'message' in body) {
				const { message } = body

				return Array.isArray(message) ? message.join(', ') : String(message)
			}
		}

		return exception instanceof Error ? exception.message : 'Internal Server Error'
	}
}
