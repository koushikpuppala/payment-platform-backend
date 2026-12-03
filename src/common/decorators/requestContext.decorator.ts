import { createParamDecorator, type ExecutionContext } from '@nestjs/common'
import type { Request } from 'express'

/** Reads the request facts in a handler: `create(@ReqContext() context: RequestInfo)`. */
export const ReqContext = createParamDecorator((_data: unknown, host: ExecutionContext) => {
	return host.switchToHttp().getRequest<Request>().context
})
