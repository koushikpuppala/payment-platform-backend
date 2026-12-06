/** Options of `@ApiStandardErrors()`: which standard errors a route cannot produce. */
export type StandardErrorOptions = {
	/** No API key needed (health): drops 401 and 403. */
	public?: boolean
	/** Needs the service key but no signed in user (register, sign in, refresh, sign out): other 401 wording, no bearer. */
	anonymous?: boolean
	/** Outside the rate limit: drops 429. */
	unthrottled?: boolean
}

/** One operation of the OpenAPI document, as far as the document builder and the contract test read it. */
export type OperationObject = {
	parameters?: unknown[]
	requestBody?: unknown
	responses: Record<string, ResponseObject>
	security?: unknown[]
	[extension: `x-${string}`]: unknown
}

/** One response of an operation. */
export type ResponseObject = {
	description?: string
	headers?: Record<string, unknown>
	content?: unknown
}

/** The few options the property helpers (`ApiUuid`, `ApiDateTime`, `ApiMoney`) let a DTO field set. */
export type DocumentedOptions = {
	description?: string
	required?: boolean
	nullable?: boolean
}

/** What `@ApiSchema()` stores on a class. */
export type SchemaMetadata = {
	name?: string
}
