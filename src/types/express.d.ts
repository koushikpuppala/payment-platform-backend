import type { RequestInfo } from './request.js'

// Adds the fields our middlewares put on every Express request.
declare global {
	namespace Express {
		interface Request {
			requestId?: string
			startTime?: number
			context?: RequestInfo
			/** The checked `Idempotency-Key` of a route marked `@IdempotentRoute()`. */
			idempotencyKey?: string
		}
	}
}
