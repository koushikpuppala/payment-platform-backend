import type { NextFunction, Request, Response } from 'express'
import type { ApiResponse, HttpErrorInfo } from '../../types/api.js'

// Errors raised by the body parser, keyed by its `type`. They happen before a route runs, so the global
// exception filter never sees them: this turns them into the standard response body instead of an HTML page.
const KNOWN: Record<string, HttpErrorInfo> = {
	'entity.too.large': { status: 413, message: 'The request body is too large.' },
	'entity.parse.failed': { status: 400, message: 'The request body is not valid JSON.' },
	'encoding.unsupported': { status: 415, message: 'The request encoding is not supported.' },
	'charset.unsupported': { status: 415, message: 'The request charset is not supported.' },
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

	const body: ApiResponse<undefined> = {
		message: known.message,
		error: true,
		statusCode: known.status,
		timestamp: new Date().toISOString(),
		endpoint: `${req.method} ${req.originalUrl}`,
		requestId: req.requestId,
	}

	res.status(known.status).json(body)
}
