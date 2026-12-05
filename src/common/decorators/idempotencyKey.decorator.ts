import { createParamDecorator, type ExecutionContext } from '@nestjs/common'
import type { Request } from 'express'

/** The checked `Idempotency-Key` of the request. Only set on a route marked `@IdempotentRoute()`. */
export const IdempotencyKey = createParamDecorator((_data: unknown, context: ExecutionContext) => {
	const key = context.switchToHttp().getRequest<Request>().idempotencyKey

	// The guard always sets it first. Reaching this without a key means the route forgot `@IdempotentRoute()`.
	if (!key) throw new Error('@IdempotencyKey() needs @IdempotentRoute() on the same route')

	return key
})
