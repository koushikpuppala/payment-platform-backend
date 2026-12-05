import type { Request } from 'express'
import type { ApiResponse } from '../../types/api.js'
import type { ErrorCode, FieldError } from '../../types/errors.js'
import { ERROR_CODES } from './errorCodes.js'

/**
 * The body of every error answer. The filter, the body parser handler and anything else that answers an
 * error build it here, so the shape is written once. The status is read from the registry.
 */
export const buildErrorBody = (
	request: Request,
	code: ErrorCode,
	message: string,
	errors?: FieldError[],
): ApiResponse<undefined> => ({
	message,
	error: true,
	code,
	...(errors ? { errors } : {}),
	statusCode: ERROR_CODES[code].status,
	timestamp: new Date().toISOString(),
	endpoint: `${request.method} ${request.originalUrl}`,
	requestId: request.requestId,
})
