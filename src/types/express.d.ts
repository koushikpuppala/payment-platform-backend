import type { AuthContext } from './auth.js'
import type { RequestInfo } from './request.js'

// Adds the fields our middlewares put on every Express request.
declare global {
	namespace Express {
		interface Request {
			requestId?: string
			startTime?: number
			context?: RequestInfo
			/** Who is signed in, set by `AccessTokenGuard` on every route that needs a user. */
			auth?: AuthContext
			/** The checked `Idempotency-Key` of a route marked `@IdempotentRoute()`. */
			idempotencyKey?: string
		}
	}
}
