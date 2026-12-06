import { isIP } from 'node:net'
import type { NextFunction, Request, Response } from 'express'
import { nanoid } from 'nanoid'
import type { Configuration } from '../../config/configuration.js'
import { matchesApiKey } from '../utils/apiKey.js'

// A request id sent by the Next server is used only when it looks like one, so a caller cannot put newlines or
// a huge string into every log line.
const SAFE_REQUEST_ID = /^[A-Za-z0-9_-]{8,64}$/

const single = (value: string | string[] | undefined): string | undefined =>
	typeof value === 'string' ? value : undefined

/**
 * Gives every request an id and decides whether to believe what the Next server says about the browser.
 *
 * The decision is made here, before any guard, because the rate limit runs before the service key check and
 * needs the real client address. A request is trusted when it carries the valid service key, or when no key is
 * configured (production refuses an empty key). Only a trusted request may set the client IP (one valid
 * `x-forwarded-for` address), the user agent (`x-client-user-agent`) and the request id (`x-request-id`).
 * Anyone else gets the socket address, their own user agent and a fresh id.
 *
 * Express `trust proxy` stays off on purpose: `req.ip` would believe `x-forwarded-for` from any caller (spec 0005).
 * It is a factory, not a class, because `bootstrap.ts` hands `use` to Express without `this`.
 */
export const createTrustedContextMiddleware =
	(config: Pick<Configuration, 'apiKey'>) => (req: Request, res: Response, next: NextFunction) => {
		const sentKey = single(req.headers['x-api-key']) ?? ''
		const trusted = !config.apiKey || matchesApiKey(sentKey, config.apiKey)

		const forwarded = trusted ? single(req.headers['x-forwarded-for'])?.trim() : undefined
		// One address only: a list (`a, b`) or anything that is not an IP is ignored, never half believed.
		const forwardedIp = forwarded && isIP(forwarded) ? forwarded : undefined

		const ownAgent = single(req.headers['user-agent']) ?? ''
		const forwardedAgent = trusted ? single(req.headers['x-client-user-agent']) : undefined

		const sentId = trusted ? single(req.headers['x-request-id']) : undefined

		req.requestId = sentId && SAFE_REQUEST_ID.test(sentId) ? sentId : nanoid()
		req.startTime = Date.now()
		req.context = {
			clientIp: forwardedIp ?? req.socket?.remoteAddress ?? '',
			userAgent: forwardedAgent ?? ownAgent,
			trusted,
		}

		res.setHeader('X-Request-Id', req.requestId)

		next()
	}
