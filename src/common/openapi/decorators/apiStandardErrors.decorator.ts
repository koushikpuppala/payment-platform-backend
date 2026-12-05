import { applyDecorators } from '@nestjs/common'
import { ApiExtension, ApiOperation, ApiResponse } from '@nestjs/swagger'
import type { StandardErrorOptions } from '../../../types/openapi.js'
import { ErrorResponseDto } from '../dto/errorResponse.dto.js'
import { X_UNTHROTTLED } from '../openapi.constants.js'

const RETRY_AFTER = {
	'Retry-After': {
		description: 'Seconds to wait before trying again.',
		schema: { type: 'integer' },
	},
}

const error = (status: number, description: string, headers?: typeof RETRY_AFTER) =>
	ApiResponse({ status, description, type: ErrorResponseDto, headers })

/**
 * Documents the errors every route can answer with: 401, 403, 429 and 500. A 400 is added by the document
 * builder to every operation that takes input (parameters or a body), because only it can see that.
 *
 * - `public: true` for a route without the API key (health): it drops 401 and 403 and clears the security
 *   requirement, so a client knows it needs no key.
 * - `unthrottled: true` for a route outside the rate limit: it drops 429 and marks the operation `x-unthrottled`.
 */
export const ApiStandardErrors = (options: StandardErrorOptions = {}) =>
	applyDecorators(
		...(options.public
			? [ApiOperation({ security: [] })]
			: [
					error(401, 'The API key is missing or wrong.'),
					error(403, 'The caller is not allowed to do this.'),
				]),
		...(options.unthrottled
			? [ApiExtension(X_UNTHROTTLED, true)]
			: [error(429, 'Too many requests.', RETRY_AFTER)]),
		error(500, 'Unexpected failure. The text is always `Internal Server Error`.'),
	)
