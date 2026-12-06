import { Injectable, type NestMiddleware } from '@nestjs/common'
import type { NextFunction, Request, Response } from 'express'
import { requestContextStorage } from '../context/requestContext.js'

/**
 * Stores facts about the request where `requestContextStorage` can read them for the rest of the request.
 * The facts come from `req.context`, which `createTrustedContextMiddleware` decided (and must run first).
 */
@Injectable()
export class RequestContextMiddleware implements NestMiddleware {
	use(req: Request, _res: Response, next: NextFunction) {
		const { clientIp = '', userAgent = '' } = req.context ?? {}

		requestContextStorage.run({ requestId: req.requestId, ip: clientIp, userAgent }, next)
	}
}
