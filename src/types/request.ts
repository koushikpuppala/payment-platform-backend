/**
 * Facts about the current request, decided once by `createTrustedContextMiddleware` (spec 0005 AC-14).
 * `clientIp` and `userAgent` are the caller's own only when `trusted` is true, which means the request carried
 * the service key (or no key is configured). Everything that records or limits by address reads these.
 */
export type RequestInfo = {
	clientIp: string
	userAgent: string
	trusted: boolean
}

/** What the AsyncLocalStorage holds for the length of one request. */
export type RequestContextData = {
	requestId?: string
	/** The client IP of `RequestInfo`. The audit log records it. */
	ip?: string
	userAgent?: string
	/** Who made the request, set by the guards: `api-key`, `anonymous` or `user:<id>`. The audit log records it. */
	actor?: string
}
