import { createParamDecorator, type ExecutionContext } from '@nestjs/common'
import type { Request } from 'express'
import type { AuthContext } from '../../types/auth.js'

/** Reads who is signed in, in a handler of a protected route: `me(@CurrentAuth() auth: AuthContext)`. */
export const CurrentAuth = createParamDecorator((_data: unknown, host: ExecutionContext) => {
	return host.switchToHttp().getRequest<Request>().auth as AuthContext
})
