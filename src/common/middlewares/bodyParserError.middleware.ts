import type { NextFunction, Request, Response } from 'express'
import type { BodyParserErrorInfo } from '../../types/errors.js'
import { buildErrorBody } from '../errors/errorBody.js'
import { ERROR_CODES } from '../errors/errorCodes.js'

// Errors raised by the body parser, keyed by its `type`. They happen before a route runs, so the global
// exception filter never sees them: this turns them into the standard error body instead of an HTML page.
// The code (and so the status) comes from the registry.
const KNOWN: Record<string, BodyParserErrorInfo> = {
	'entity.too.large': { code: 'PAYLOAD_TOO_LARGE', message: 'The request body is too large.' },
	'entity.parse.failed': { code: 'BAD_REQUEST', message: 'The request body is not valid JSON.' },
	'encoding.unsupported': {
		code: 'UNSUPPORTED_MEDIA_TYPE',
		message: 'The request encoding is not supported.',
	},
	'charset.unsupported': {
		code: 'UNSUPPORTED_MEDIA_TYPE',
		message: 'The request charset is not supported.',
	},
}

/** An Express error handler (it has four arguments). Register it right after the body parser. */
export const bodyParserErrorHandler = (
	error: unknown,
	req: Request,
	res: Response,
	next: NextFunction,
) => {
	const type =
		typeof error === 'object' && error !== null && 'type' in error ? String(error.type) : ''
	const known = KNOWN[type]

	if (!known) return next(error)

	res.status(ERROR_CODES[known.code].status).json(buildErrorBody(req, known.code, known.message))
}
