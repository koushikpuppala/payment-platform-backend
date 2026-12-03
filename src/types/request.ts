/** Facts about the current request, filled in by RequestContextMiddleware. */
export type RequestInfo = {
	ip: string
	userAgent: string
}

/** What the AsyncLocalStorage holds for the length of one request. */
export type RequestContextData = {
	requestId?: string
	ip?: string
	userAgent?: string
	/** Who made the request, set by the guard. The audit log records it. */
	actor?: string
}
