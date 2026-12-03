import { type ExecutionContext, UnauthorizedException } from '@nestjs/common'
import type { Reflector } from '@nestjs/core'
import type { Configuration } from '../../config/configuration.js'
import { ApiKeyGuard } from './apiKey.guard.js'

const guardFor = (apiKey: string | undefined, isPublic = false) => {
	const reflector = { getAllAndOverride: () => isPublic } as unknown as Reflector

	return new ApiKeyGuard(reflector, { apiKey } as Configuration)
}

const contextWith = (header?: string) =>
	({
		getHandler: () => undefined,
		getClass: () => undefined,
		switchToHttp: () => ({ getRequest: () => ({ header: () => header }) }),
	}) as unknown as ExecutionContext

describe('ApiKeyGuard', () => {
	it('lets everything through when no API_KEY is set', () => {
		expect(guardFor(undefined).canActivate(contextWith())).toBe(true)
	})

	it('lets @Public routes through', () => {
		expect(guardFor('secret', true).canActivate(contextWith())).toBe(true)
	})

	it('accepts the right key', () => {
		expect(guardFor('secret').canActivate(contextWith('secret'))).toBe(true)
	})

	it('rejects a missing or wrong key', () => {
		expect(() => guardFor('secret').canActivate(contextWith())).toThrow(UnauthorizedException)
		expect(() => guardFor('secret').canActivate(contextWith('nope!!'))).toThrow(
			UnauthorizedException,
		)
	})
})
