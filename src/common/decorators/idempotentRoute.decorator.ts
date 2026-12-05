import { applyDecorators, UseGuards } from '@nestjs/common'
import { ApiExtension, ApiHeader, ApiResponse } from '@nestjs/swagger'
import { IdempotencyKeyGuard } from '../guards/idempotencyKey.guard.js'
import { ErrorResponseDto } from '../openapi/dto/errorResponse.dto.js'
import { IDEMPOTENCY_KEY_HEADER, X_IDEMPOTENT } from '../openapi/openapi.constants.js'

/**
 * Marks a route that moves money (create payment, retry with a new attempt, create refund): the caller must send
 * an `Idempotency-Key` header, checked by a guard before the body is. It also documents the header, the two
 * refusals a key can cause, and (through the document builder) the `Idempotent-Replayed` response header.
 * Reconcile does not use it. Read the key in the handler with `@IdempotencyKey()`.
 */
export const IdempotentRoute = () =>
	applyDecorators(
		UseGuards(IdempotencyKeyGuard),
		ApiExtension(X_IDEMPOTENT, true),
		ApiHeader({
			name: IDEMPOTENCY_KEY_HEADER,
			required: true,
			description: 'A unique key for this attempt. Send the same key to retry safely.',
			schema: { type: 'string', minLength: 8, maxLength: 64, pattern: '^[A-Za-z0-9_-]{8,64}$' },
		}),
		ApiResponse({
			status: 409,
			description: 'IDEMPOTENCY_KEY_IN_FLIGHT: a request with this key is still being processed.',
			type: ErrorResponseDto,
		}),
		ApiResponse({
			status: 422,
			description:
				'IDEMPOTENCY_KEY_REUSED: this key was already used with a different request body.',
			type: ErrorResponseDto,
		}),
	)
