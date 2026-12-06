import { type CanActivate, type ExecutionContext, Injectable } from '@nestjs/common'
import { Reflector } from '@nestjs/core'
import type { Request } from 'express'
import { ALLOW_ANONYMOUS_KEY } from '../decorators/allowAnonymous.decorator.js'
import { ANY_SIGNED_IN_USER_KEY } from '../decorators/anySignedInUser.decorator.js'
import { IS_PUBLIC_KEY } from '../decorators/public.decorator.js'
import { REQUIRED_PERMISSION_KEY } from '../decorators/requirePermission.decorator.js'
import { AppException } from '../errors/appException.js'
import { LoggerService } from '../logger/logger.service.js'

/**
 * Checks the permission a route asks for (spec 0006 child 0004, AC-2, AC-3). It runs right after
 * `AccessTokenGuard`, which puts the role's permission keys on `req.auth` from the database. Order: rate limit,
 * service key, access token, permission.
 *
 * It fails closed: a route that is not `@Public()` or `@AllowAnonymous()` and states neither
 * `@RequirePermission(...)` nor `@AnySignedInUser()` is refused with 403, even if the scan test was skipped.
 * A refusal is logged at warn with ids only.
 */
@Injectable()
export class PermissionGuard implements CanActivate {
	constructor(
		private readonly reflector: Reflector,
		private readonly logger: LoggerService,
	) {}

	canActivate(context: ExecutionContext): boolean {
		const targets = [context.getHandler(), context.getClass()]

		if (
			this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, targets) ||
			this.reflector.getAllAndOverride<boolean>(ALLOW_ANONYMOUS_KEY, targets)
		)
			return true

		const key = this.reflector.getAllAndOverride<string | undefined>(
			REQUIRED_PERMISSION_KEY,
			targets,
		)

		if (key === undefined) {
			if (this.reflector.getAllAndOverride<boolean>(ANY_SIGNED_IN_USER_KEY, targets)) return true

			return this.refuse(context, 'route states no protection')
		}

		const auth = context.switchToHttp().getRequest<Request>().auth

		if (!auth?.permissions.includes(key)) return this.refuse(context, key)

		return true
	}

	private refuse(context: ExecutionContext, needed: string): never {
		const request = context.switchToHttp().getRequest<Request>()

		this.logger.warn('Permission refused', 'PermissionGuard', {
			userId: request.auth?.userId,
			role: request.auth?.role,
			needed,
			route: `${context.getClass().name}.${context.getHandler().name}`,
		})

		throw new AppException('FORBIDDEN', 'You are not allowed to do this.')
	}
}
