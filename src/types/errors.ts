import type { ERROR_CODES } from '../common/errors/errorCodes.js'

/** Every error code the API can answer with. The registry is `ERROR_CODES` (spec 0003). */
export type ErrorCode = keyof typeof ERROR_CODES

/** What the registry holds for one code. The status always comes from here, never from the thrower. */
export type ErrorCodeEntry = {
	status: number
}

/** One failed field of a request: a dotted path (`items.0.amount`) and what is wrong with it. */
export type FieldError = {
	field: string
	message: string
}

/** What the exception filter works out from whatever was thrown, before it builds the answer. */
export type DescribedError = {
	code: ErrorCode
	message: string
	errors?: FieldError[]
}

/** A body parser failure and the code it answers with. */
export type BodyParserErrorInfo = {
	code: ErrorCode
	message: string
}
