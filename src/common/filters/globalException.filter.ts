import { type ArgumentsHost, Catch, type ExceptionFilter, HttpException } from '@nestjs/common'
import type { Request, Response } from 'express'
import { isDatabaseUnavailableError } from '../../database/databaseErrors.js'
import type { DescribedError, ErrorCode } from '../../types/errors.js'
import { AppException } from '../errors/appException.js'
import { buildErrorBody } from '../errors/errorBody.js'
import { codeForStatus, ERROR_CODES } from '../errors/errorCodes.js'
import { LoggerService } from '../logger/logger.service.js'

const UNAVAILABLE_MESSAGE = 'Service temporarily unavailable. Please try again shortly.'
const INTERNAL_MESSAGE = 'Internal Server Error'

// How long a client is told to wait when the code did not bring its own `Retry-After`, in seconds.
const DEFAULT_RETRY_AFTER: Partial<Record<ErrorCode, number>> = {
	RATE_LIMITED: 60,
	SERVICE_UNAVAILABLE: 30,
}

/** Turns every error into the same JSON shape as a success response, with a registry code, and logs it. */
@Catch()
export class GlobalExceptionFilter implements ExceptionFilter {
	constructor(private readonly logger: LoggerService) {}

	catch(exception: unknown, host: ArgumentsHost) {
		const http = host.switchToHttp()
		const request = http.getRequest<Request>()
		const response = http.getResponse<Response>()

		const { code, message, errors } = this.describe(exception)
		const status = ERROR_CODES[code].status
		const meta = { status, code, method: request.method, path: request.originalUrl }

		// A 5xx is our fault: log it as an error with the stack. A 4xx is the client's: a warning is enough.
		if (status >= 500)
			this.logger.error(
				message,
				exception instanceof Error ? exception : undefined,
				'GlobalExceptionFilter',
				meta,
			)
		else this.logger.warn(message, 'GlobalExceptionFilter', meta)

		const retryAfter = DEFAULT_RETRY_AFTER[code]

		if (retryAfter && !response.getHeader('Retry-After'))
			response.setHeader('Retry-After', String(retryAfter))

		// Never show a client the text of a 5xx: it may name tables or file paths.
		const shown = status >= 500 ? this.fixedTextFor(code) : message

		response.status(status).json(buildErrorBody(request, code, shown, errors))
	}

	private fixedTextFor(code: ErrorCode): string {
		return code === 'SERVICE_UNAVAILABLE' ? UNAVAILABLE_MESSAGE : INTERNAL_MESSAGE
	}

	// Works out the code, the real message (for the log) and the field list, from whatever was thrown.
	private describe(exception: unknown): DescribedError {
		if (isDatabaseUnavailableError(exception))
			return { code: 'SERVICE_UNAVAILABLE', message: this.messageOf(exception) }

		if (exception instanceof AppException)
			return { code: exception.code, message: this.messageOf(exception), errors: exception.errors }

		if (exception instanceof HttpException)
			return { code: codeForStatus(exception.getStatus()), message: this.messageOf(exception) }

		return { code: 'INTERNAL_ERROR', message: this.messageOf(exception) }
	}

	// A Nest exception may carry a list of messages; join them into one line.
	private messageOf(exception: unknown): string {
		if (exception instanceof HttpException) {
			const body = exception.getResponse()

			if (typeof body === 'string') return body

			if (typeof body === 'object' && body !== null && 'message' in body) {
				const { message } = body

				return Array.isArray(message) ? message.join(', ') : String(message)
			}
		}

		return exception instanceof Error ? exception.message : INTERNAL_MESSAGE
	}
}
