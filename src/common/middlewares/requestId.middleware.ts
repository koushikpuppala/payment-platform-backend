import { Injectable, type NestMiddleware } from '@nestjs/common'
import type { NextFunction, Request, Response } from 'express'
import { nanoid } from 'nanoid'

/** Gives every request an id, sends it back as `X-Request-Id`, and notes when the request started. */
@Injectable()
export class RequestIdMiddleware implements NestMiddleware {
	use(req: Request, res: Response, next: NextFunction) {
		req.requestId = nanoid()
		req.startTime = Date.now()

		res.setHeader('X-Request-Id', req.requestId)

		next()
	}
}
