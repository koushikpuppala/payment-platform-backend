import { type CanActivate, type ExecutionContext, Injectable } from '@nestjs/common'
import { Reflector } from '@nestjs/core'
import type { Request } from 'express'
import { DatabaseService } from '../../database/database.service.js'
import { UserStatus } from '../../generated/prisma/client.js'
import { TokenService } from '../auth/token.service.js'
import { Clock } from '../clock/clock.js'
import { requestContextStorage } from '../context/requestContext.js'
import { ALLOW_ANONYMOUS_KEY } from '../decorators/allowAnonymous.decorator.js'
import { IS_PUBLIC_KEY } from '../decorators/public.decorator.js'
import { REQUIRED_ROLES_KEY } from '../decorators/requireRole.decorator.js'
import { AppException } from '../errors/appException.js'

const BEARER = /^Bearer ([^\s]+)$/i

/**
 * Checks the signed in user on every route except `@Public()` ones (no service key, no user) and
 * `@AllowAnonymous()` ones (service key, no user). Spec 0005 AC-7. It runs right after `ApiKeyGuard`.
 *
 * A valid token is not enough: the session and the user are read by primary key on every request, so signing
 * out or suspending an account stops access at once. The role is read from the database too, never from the
 * token, so a role change applies at once.
 */
@Injectable()
export class AccessTokenGuard implements CanActivate {
	constructor(
		private readonly reflector: Reflector,
		private readonly tokens: TokenService,
		private readonly db: DatabaseService,
		private readonly clock: Clock,
	) {}

	async canActivate(context: ExecutionContext): Promise<boolean> {
		const targets = [context.getHandler(), context.getClass()]

		if (
			this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, targets) ||
			this.reflector.getAllAndOverride<boolean>(ALLOW_ANONYMOUS_KEY, targets)
		)
			return true

		const request = context.switchToHttp().getRequest<Request>()
		const token = BEARER.exec(request.header('authorization') ?? '')?.[1]
		const claims = token ? await this.tokens.verifyAccessToken(token) : null

		if (!claims) throw this.unauthorized()

		const session = await this.db.session.findUnique({
			where: { id: claims.sid },
			select: {
				userId: true,
				revokedAt: true,
				expiresAt: true,
				user: {
					select: {
						status: true,
						role: {
							select: {
								name: true,
								rolePermissions: { select: { permission: { select: { key: true } } } },
							},
						},
					},
				},
			},
		})

		// The session must be this user's own, not revoked, and not past its idle expiry, and the user active.
		if (
			!session ||
			session.userId !== claims.sub ||
			session.revokedAt !== null ||
			session.expiresAt.getTime() <= this.clock.now().getTime() ||
			session.user.status !== UserStatus.ACTIVE
		)
			throw this.unauthorized()

		const role = session.user.role.name
		const required = this.reflector.getAllAndOverride<string[] | undefined>(
			REQUIRED_ROLES_KEY,
			targets,
		)

		if (required && !required.includes(role))
			throw new AppException('FORBIDDEN', 'You are not allowed to do this.')

		// The role's permission keys are read in the same query as the user, so a changed grant applies on the next
		// request and the token never carries them (spec 0006 child 0004, AC-2).
		request.auth = {
			userId: claims.sub,
			role,
			sessionId: claims.sid,
			permissions: session.user.role.rolePermissions.map(grant => grant.permission.key),
		}

		// The audit log records this as the actor of any change made during the request.
		const store = requestContextStorage.getStore()

		if (store) store.actor = `user:${claims.sub}`

		return true
	}

	// One answer for every reason (no token, bad token, revoked, expired, suspended), so it leaks nothing.
	private unauthorized() {
		return new AppException('UNAUTHORIZED', 'Sign in to continue.')
	}
}
