import { applyDecorators } from '@nestjs/common'
import { ApiExtension, ApiOperation, ApiResponse } from '@nestjs/swagger'
import type { StandardErrorOptions } from '../../../types/openapi.js'
import { ErrorResponseDto } from '../dto/errorResponse.dto.js'
import { API_KEY_HEADER, BEARER_SCHEME, X_UNTHROTTLED } from '../openapi.constants.js'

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
 * - `anonymous: true` for a route that needs the service key but no signed in user (register, sign in, refresh,
 *   sign out): it keeps the document's service key requirement and words the 401 for credentials and tokens.
 *   Every other route needs the service key and a bearer token, and says so in its own security requirement.
 * - `unthrottled: true` for a route outside the rate limit: it drops 429 and marks the operation `x-unthrottled`.
 */
export const ApiStandardErrors = (options: StandardErrorOptions = {}) =>
	applyDecorators(
		...(options.public
			? [ApiOperation({ security: [] })]
			: options.anonymous
				? [
						error(
							401,
							'The API key is missing or wrong, or the credentials or token are not valid.',
						),
						error(403, 'The API key is wrong, or the account is suspended.'),
					]
				: [
						ApiOperation({ security: [{ [API_KEY_HEADER]: [], [BEARER_SCHEME]: [] }] }),
						error(
							401,
							'The API key is missing or wrong, or the bearer token is missing, expired or no longer valid.',
						),
						error(403, 'The caller is not allowed to do this.'),
					]),
		...(options.unthrottled
			? [ApiExtension(X_UNTHROTTLED, true)]
			: [error(429, 'Too many requests.', RETRY_AFTER)]),
		error(500, 'Unexpected failure. The text is always `Internal Server Error`.'),
	)
