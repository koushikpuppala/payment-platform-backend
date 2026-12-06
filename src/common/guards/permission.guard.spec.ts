// covers: spec 0006 child 0004 AC-2, AC-3
import type { ExecutionContext } from '@nestjs/common'
import type { Reflector } from '@nestjs/core'
import { ALLOW_ANONYMOUS_KEY } from '../decorators/allowAnonymous.decorator.js'
import { ANY_SIGNED_IN_USER_KEY } from '../decorators/anySignedInUser.decorator.js'
import { IS_PUBLIC_KEY } from '../decorators/public.decorator.js'
import { REQUIRED_PERMISSION_KEY } from '../decorators/requirePermission.decorator.js'
import type { AppException } from '../errors/appException.js'
import type { LoggerService } from '../logger/logger.service.js'
import { PermissionGuard } from './permission.guard.js'

class Demo {
	list() {}
}

const build = (metadata: Record<string, unknown>, permissions?: string[]) => {
	const warn = vi.fn()
	const reflector = { getAllAndOverride: (key: string) => metadata[key] } as unknown as Reflector
	const guard = new PermissionGuard(reflector, { warn } as unknown as LoggerService)
	const request = { auth: permissions ? { userId: 'u1', role: 'staff', permissions } : undefined }
	const context = {
		getHandler: () => Demo.prototype.list,
		getClass: () => Demo,
		switchToHttp: () => ({ getRequest: () => request }),
	} as unknown as ExecutionContext

	return { guard, context, warn }
}

const refusal = (run: () => unknown): AppException => {
	try {
		run()
	} catch (error) {
		return error as AppException
	}

	throw new Error('expected a refusal')
}

describe('PermissionGuard', () => {
	it('lets a caller through who holds the key', () => {
		const { guard, context } = build({ [REQUIRED_PERMISSION_KEY]: 'audit.read' }, ['audit.read'])

		expect(guard.canActivate(context)).toBe(true)
	})

	it('answers 403 FORBIDDEN to a caller who lacks the key, and logs ids only', () => {
		const { guard, context, warn } = build({ [REQUIRED_PERMISSION_KEY]: 'audit.read' }, [
			'invoices.read',
		])
		const error = refusal(() => guard.canActivate(context))

		expect(error.code).toBe('FORBIDDEN')
		expect(error.getStatus()).toBe(403)
		expect(warn).toHaveBeenCalledWith(
			'Permission refused',
			'PermissionGuard',
			expect.objectContaining({ userId: 'u1', role: 'staff', needed: 'audit.read' }),
		)
	})

	it.each([
		['@Public()', { [IS_PUBLIC_KEY]: true }],
		['@AllowAnonymous()', { [ALLOW_ANONYMOUS_KEY]: true }],
	])('lets a %s route through with no user at all', (_name, metadata) => {
		const { guard, context } = build(metadata)

		expect(guard.canActivate(context)).toBe(true)
	})

	it('lets any signed in user through a route marked @AnySignedInUser()', () => {
		const { guard, context } = build({ [ANY_SIGNED_IN_USER_KEY]: true }, [])

		expect(guard.canActivate(context)).toBe(true)
	})

	it('fails closed: a route that states no protection is refused, whoever calls it', () => {
		const { guard, context, warn } = build({}, ['audit.read', 'gateways.manage'])

		expect(refusal(() => guard.canActivate(context)).code).toBe('FORBIDDEN')
		expect(warn).toHaveBeenCalled()
	})

	it('refuses a route that asks for a key when there is no signed in user', () => {
		const { guard, context } = build({ [REQUIRED_PERMISSION_KEY]: 'audit.read' })

		expect(refusal(() => guard.canActivate(context)).code).toBe('FORBIDDEN')
	})
})
