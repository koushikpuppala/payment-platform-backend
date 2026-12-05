import { type CanActivate, type ExecutionContext, Injectable } from '@nestjs/common'
import type { Request } from 'express'
import { AppException } from '../errors/appException.js'
import { IDEMPOTENCY_KEY_HEADER } from '../openapi/openapi.constants.js'

// 8 to 64 characters of letters, digits, underscore and hyphen. Long enough to be unique, short enough to index.
export const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_-]{8,64}$/

/**
 * Checks the `Idempotency-Key` header of a route marked `@IdempotentRoute()`, and keeps the checked key on
 * the request for `@IdempotencyKey()`. It is a guard on purpose: guards run before pipes, so a missing or
 * malformed key fails before the body is validated and before any work starts.
 */
@Injectable()
export class IdempotencyKeyGuard implements CanActivate {
	canActivate(context: ExecutionContext): boolean {
		const request = context.switchToHttp().getRequest<Request>()
		const sent = request.header(IDEMPOTENCY_KEY_HEADER)

		if (!sent)
			throw new AppException(
				'IDEMPOTENCY_KEY_REQUIRED',
				`The ${IDEMPOTENCY_KEY_HEADER} header is required for this request.`,
			)

		if (!IDEMPOTENCY_KEY_PATTERN.test(sent))
			throw new AppException(
				'IDEMPOTENCY_KEY_INVALID',
				`The ${IDEMPOTENCY_KEY_HEADER} header must be 8 to 64 characters: letters, digits, _ and -.`,
			)

		request.idempotencyKey = sent

		return true
	}
}
