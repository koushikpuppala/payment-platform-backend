import { Injectable, type NestMiddleware } from '@nestjs/common'
import type { NextFunction, Request, Response } from 'express'
import { requestContextStorage } from '../context/requestContext.js'

/** Stores facts about the request where `requestContextStorage` can read them for the rest of the request. */
@Injectable()
export class RequestContextMiddleware implements NestMiddleware {
	use(req: Request, _res: Response, next: NextFunction) {
		// req.ip already follows the trust proxy setting. Reading X-Forwarded-For here would let any client
		// choose the address that ends up in logs.
		const ip = req.ip || req.socket?.remoteAddress || ''
		const userAgent = req.headers['user-agent'] ?? ''

		req.context = { ip, userAgent }

		requestContextStorage.run({ requestId: req.requestId, ip, userAgent }, next)
	}
}
