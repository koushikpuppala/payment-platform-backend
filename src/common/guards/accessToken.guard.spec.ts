import type { ExecutionContext } from '@nestjs/common'
import type { Reflector } from '@nestjs/core'
import type { DatabaseService } from '../../database/database.service.js'
import type { AccessTokenClaims } from '../../types/auth.js'
import type { TokenService } from '../auth/token.service.js'
import type { Clock } from '../clock/clock.js'
import { requestContextStorage } from '../context/requestContext.js'
import { ALLOW_ANONYMOUS_KEY } from '../decorators/allowAnonymous.decorator.js'
import { IS_PUBLIC_KEY } from '../decorators/public.decorator.js'
import { REQUIRED_ROLES_KEY } from '../decorators/requireRole.decorator.js'
import { AppException } from '../errors/appException.js'
import { AccessTokenGuard } from './accessToken.guard.js'

const NOW = new Date('2026-12-05T10:00:00.000Z')
const CLAIMS: AccessTokenClaims = { sub: 'user-1', sid: 'session-1', iat: 0, exp: 900 }

type Setup = {
	metadata?: Record<string, unknown>
	claims?: AccessTokenClaims | null
	session?: object | null
}

const session = (change: object = {}) => ({
	userId: 'user-1',
	revokedAt: null,
	expiresAt: new Date(NOW.getTime() + 60_000),
	user: { status: 'ACTIVE', role: { name: 'customer', rolePermissions: [] } },
	...change,
})

const build = ({ metadata = {}, claims = CLAIMS, session: found = session() }: Setup = {}) => {
	const verifyAccessToken = vi.fn(async () => claims)
	const findUnique = vi.fn(async () => found)
	const reflector = { getAllAndOverride: (key: string) => metadata[key] } as unknown as Reflector
	const guard = new AccessTokenGuard(
		reflector,
		{ verifyAccessToken } as unknown as TokenService,
		{ session: { findUnique } } as unknown as DatabaseService,
		{ now: () => NOW } as unknown as Clock,
	)

	return { guard, verifyAccessToken, findUnique }
}

const contextWith = (authorization?: string) => {
	const request: { auth?: unknown; header: (name: string) => string | undefined } = {
		header: name => (name === 'authorization' ? authorization : undefined),
	}
	const context = {
		getHandler: () => undefined,
		getClass: () => undefined,
		switchToHttp: () => ({ getRequest: () => request }),
	} as unknown as ExecutionContext

	return { context, request }
}

const refusal = async (promise: Promise<unknown>) => {
	const error = await promise.then(
		() => null,
		(caught: unknown) => caught,
	)

	expect(error).toBeInstanceOf(AppException)

	return error as AppException
}

// covers: spec 0005 AC-7 (the guard verifies the token, then reads the session and user by primary key)
describe('AccessTokenGuard', () => {
	describe('routes that need no user', () => {
		it.each([
			['@Public()', IS_PUBLIC_KEY],
			['@AllowAnonymous()', ALLOW_ANONYMOUS_KEY],
		])('lets a %s route through without reading the token or the database', async (_label, key) => {
			const { guard, verifyAccessToken, findUnique } = build({ metadata: { [key]: true } })

			await expect(guard.canActivate(contextWith().context)).resolves.toBe(true)
			expect(verifyAccessToken).not.toHaveBeenCalled()
			expect(findUnique).not.toHaveBeenCalled()
		})
	})

	describe('the bearer header', () => {
		it.each([
			['no header', undefined],
			['an empty header', ''],
			['another scheme', 'Basic dXNlcjpwYXNz'],
			['the word Bearer with no token', 'Bearer'],
			['the word Bearer and a space only', 'Bearer '],
			['a token with a space inside', 'Bearer abc def'],
			['two spaces before the token', 'Bearer  abc'],
			['the token with no scheme', 'abc.def.ghi'],
		])(
			'refuses %s with 401 UNAUTHORIZED, and never asks the token service',
			async (_label, header) => {
				const { guard, verifyAccessToken } = build()
				const error = await refusal(guard.canActivate(contextWith(header).context))

				expect(error.code).toBe('UNAUTHORIZED')
				expect(error.getStatus()).toBe(401)
				expect(verifyAccessToken).not.toHaveBeenCalled()
			},
		)

		it('hands the bare token to the token service, and accepts the scheme in any letter case', async () => {
			const { guard, verifyAccessToken } = build()

			await guard.canActivate(contextWith('bearer the.token.value').context)

			expect(verifyAccessToken).toHaveBeenCalledWith('the.token.value')
		})
	})

	describe('the session and user checks', () => {
		it('refuses a token the token service rejects, without reading the database', async () => {
			const { guard, findUnique } = build({ claims: null })

			await refusal(guard.canActivate(contextWith('Bearer x').context))
			expect(findUnique).not.toHaveBeenCalled()
		})

		it('reads the session by its primary key, the sid of the token', async () => {
			const { guard, findUnique } = build()

			await guard.canActivate(contextWith('Bearer x').context)

			expect(findUnique).toHaveBeenCalledWith(
				expect.objectContaining({ where: { id: 'session-1' } }),
			)
		})

		it.each([
			['a session that does not exist', null],
			['a session that belongs to another user', session({ userId: 'someone-else' })],
			['a revoked session', session({ revokedAt: new Date(NOW.getTime() - 1) })],
			['a session that expires at this very moment', session({ expiresAt: NOW })],
			['a session past its idle expiry', session({ expiresAt: new Date(NOW.getTime() - 1000) })],
			[
				'a suspended user',
				session({ user: { status: 'SUSPENDED', role: { name: 'customer', rolePermissions: [] } } }),
			],
		])('refuses %s', async (_label, found) => {
			const { guard } = build({ session: found })
			const error = await refusal(guard.canActivate(contextWith('Bearer x').context))

			expect(error.code).toBe('UNAUTHORIZED')
		})

		it('accepts a session that expires one millisecond from now', async () => {
			const { guard } = build({ session: session({ expiresAt: new Date(NOW.getTime() + 1) }) })

			await expect(guard.canActivate(contextWith('Bearer x').context)).resolves.toBe(true)
		})

		it('gives every refusal the same answer, so it reveals which check failed to nobody', async () => {
			const reasons = [
				build({ claims: null }),
				build({ session: null }),
				build({ session: session({ userId: 'other' }) }),
				build({ session: session({ revokedAt: NOW }) }),
				build({ session: session({ expiresAt: NOW }) }),
				build({
					session: session({
						user: { status: 'SUSPENDED', role: { name: 'customer', rolePermissions: [] } },
					}),
				}),
			]
			const answers = await Promise.all(
				reasons.map(({ guard }) => refusal(guard.canActivate(contextWith('Bearer x').context))),
			)

			expect(
				new Set(answers.map(error => `${error.getStatus()} ${error.code} ${error.message}`)).size,
			).toBe(1)
		})
	})

	describe('what a passing request carries', () => {
		it('puts the user id, the role from the database and the session id on the request', async () => {
			const { guard } = build({
				session: session({
					user: { status: 'ACTIVE', role: { name: 'staff', rolePermissions: [] } },
				}),
			})
			const { context, request } = contextWith('Bearer x')

			await guard.canActivate(context)

			expect(request.auth).toEqual({
				userId: 'user-1',
				role: 'staff',
				sessionId: 'session-1',
				permissions: [],
			})
		})

		it("carries the role's permission keys from the same query, never from the token (spec 0006 child 0004 AC-2)", async () => {
			const { guard } = build({
				session: session({
					user: {
						status: 'ACTIVE',
						role: {
							name: 'staff',
							rolePermissions: [
								{ permission: { key: 'invoices.read' } },
								{ permission: { key: 'payments.reconcile' } },
							],
						},
					},
				}),
			})
			const { context, request } = contextWith('Bearer x')

			await guard.canActivate(context)

			expect(request.auth).toMatchObject({ permissions: ['invoices.read', 'payments.reconcile'] })
		})

		it('makes the signed in user the actor of the audit log', async () => {
			const { guard } = build()
			const store: { actor?: string } = { actor: 'api-key' }

			await requestContextStorage.run(store, () =>
				guard.canActivate(contextWith('Bearer x').context),
			)

			expect(store.actor).toBe('user:user-1')
		})

		it('runs fine when there is no request context to write the actor to', async () => {
			const { guard } = build()

			await expect(guard.canActivate(contextWith('Bearer x').context)).resolves.toBe(true)
		})
	})

	describe('@RequireRole', () => {
		const withRoles = (roles: string[] | undefined, role: string) =>
			build({
				metadata: roles ? { [REQUIRED_ROLES_KEY]: roles } : {},
				session: session({ user: { status: 'ACTIVE', role: { name: role, rolePermissions: [] } } }),
			})

		it.each([
			['customer', 'admin'],
			['staff', 'admin'],
		])('refuses a %s on an %s only route with 403 FORBIDDEN', async (role, needed) => {
			const { guard } = withRoles([needed], role)
			const error = await refusal(guard.canActivate(contextWith('Bearer x').context))

			expect(error.code).toBe('FORBIDDEN')
			expect(error.getStatus()).toBe(403)
		})

		it('lets the named role through, and any role of a list', async () => {
			await expect(
				withRoles(['admin'], 'admin').guard.canActivate(contextWith('Bearer x').context),
			).resolves.toBe(true)
			await expect(
				withRoles(['staff', 'admin'], 'staff').guard.canActivate(contextWith('Bearer x').context),
			).resolves.toBe(true)
		})

		it('lets every role through a route that names none', async () => {
			await expect(
				withRoles(undefined, 'customer').guard.canActivate(contextWith('Bearer x').context),
			).resolves.toBe(true)
		})

		it('checks the user first: a missing token is 401, never 403', async () => {
			const { guard } = build({ metadata: { [REQUIRED_ROLES_KEY]: ['admin'] }, claims: null })
			const error = await refusal(guard.canActivate(contextWith().context))

			expect(error.getStatus()).toBe(401)
		})

		it('does not set the request user or the actor when the role is refused', async () => {
			const { guard } = withRoles(['admin'], 'customer')
			const { context, request } = contextWith('Bearer x')
			const store: { actor?: string } = {}

			await requestContextStorage.run(store, () => refusal(guard.canActivate(context)))

			expect(request.auth).toBeUndefined()
			expect(store.actor).toBeUndefined()
		})
	})
})
