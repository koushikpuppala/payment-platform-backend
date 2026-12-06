import { Global, Module } from '@nestjs/common'
import { AccessScopeService } from './auth/accessScope.service.js'
import { PermissionGuard } from './guards/permission.guard.js'
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR, Reflector } from '@nestjs/core'
import { type ThrottlerOptions, ThrottlerModule } from '@nestjs/throttler'
import type { Request } from 'express'
import type { AuthLimitName } from '../types/throttle.js'
import { Configuration } from '../config/configuration.js'
import { AuthCoreModule } from './auth/authCore.module.js'
import { RandomModule } from './random/random.module.js'
import { ClockModule } from './clock/clock.module.js'
import { AUTH_THROTTLE_KEY } from './decorators/authThrottle.decorator.js'
import { GlobalExceptionFilter } from './filters/globalException.filter.js'
import { AccessTokenGuard } from './guards/accessToken.guard.js'
import { ApiKeyGuard } from './guards/apiKey.guard.js'
import { AppThrottlerGuard } from './guards/throttler.guard.js'
import { LoggerInterceptor } from './interceptors/logger.interceptor.js'
import { ResponseInterceptor } from './interceptors/response.interceptor.js'
import { PaginationService } from './service/pagination.service.js'
import { StorageModule } from './storage/storage.module.js'
import { AUTH_LIMITS } from './utils/authLimits.js'
import { normaliseEmail } from './utils/normaliseEmail.js'
import { perMinute, THROTTLE_TTL_MS } from './utils/throttle.js'

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

const reflector = new Reflector()

// The email a sign in body names, trimmed and lowercased like the rest of the app, or undefined when it is not text.
const bodyEmail = (request: Request): string | undefined => {
	const { email } = (request.body ?? {}) as Record<string, unknown>

	return typeof email === 'string' ? normaliseEmail(email) : undefined
}

/**
 * One named sign in limit (spec 0005 AC-13). It is declared globally and skipped for every route whose handler does
 * not carry `@AuthThrottle('<name>')`. A throttler's own `skipIf` replaces the global one, so the on and off switch is
 * repeated here. `loginEmail` counts per email, and is skipped when the body has no email text (validation answers).
 */
const authThrottler = (
	name: AuthLimitName,
	config: Configuration,
	options: Partial<ThrottlerOptions> = {},
): ThrottlerOptions => ({
	name,
	...AUTH_LIMITS[name],
	...options,
	skipIf: context => {
		if (!config.throttleEnabled) return true

		const marked = reflector.get<AuthLimitName[] | undefined>(
			AUTH_THROTTLE_KEY,
			context.getHandler(),
		)

		return !marked?.includes(name) || (options.skipIf?.(context) as boolean | undefined) === true
	},
})

/** Wires the shared pieces into every request: filter, guard and interceptors run app wide. */
@Global()
@Module({
	imports: [
		StorageModule,
		ClockModule,
		RandomModule,
		AuthCoreModule,
		// Rate limiting: a limit per client IP per minute, and a stricter one for requests that change data.
		// Both read their numbers from the environment (THROTTLE_LIMIT, THROTTLE_WRITE_LIMIT) on each request.
		ThrottlerModule.forRootAsync({
			inject: [Configuration],
			useFactory: (config: Configuration) => ({
				skipIf: () => !config.throttleEnabled,
				throttlers: [
					{ name: 'default', ttl: THROTTLE_TTL_MS, limit: perMinute('THROTTLE_LIMIT', 100) },
					{
						name: 'write',
						ttl: THROTTLE_TTL_MS,
						limit: perMinute('THROTTLE_WRITE_LIMIT', 30),
						// A throttler's own skipIf replaces the global one, so the switch is repeated here. Without it
						// THROTTLE_ENABLED=false would leave this limit on.
						skipIf: context =>
							!config.throttleEnabled ||
							READ_METHODS.has(context.switchToHttp().getRequest<Request>().method),
					},
					// The sign in limits (spec 0005 AC-13). Each one runs only on a route that names it.
					authThrottler('register', config),
					authThrottler('loginIp', config),
					authThrottler('loginEmail', config, {
						getTracker: request => bodyEmail(request as Request) ?? '',
						// No email text: nothing to count, and validation answers 400 on its own.
						skipIf: context =>
							bodyEmail(context.switchToHttp().getRequest<Request>()) === undefined,
					}),
					authThrottler('refresh', config),
					// Account recovery limits (spec 0007 child 0002 AC-10).
					authThrottler('forgotIp', config),
					authThrottler('forgotEmail', config, {
						getTracker: request => bodyEmail(request as Request) ?? '',
						skipIf: context =>
							bodyEmail(context.switchToHttp().getRequest<Request>()) === undefined,
					}),
					authThrottler('resetIp', config),
					authThrottler('verifyIp', config),
					authThrottler('changePasswordIp', config),
				],
			}),
		}),
	],
	providers: [
		PaginationService,
		AccessScopeService,
		{ provide: APP_FILTER, useClass: GlobalExceptionFilter },
		// The rate limit runs before the API key check, so guessing keys is slowed down too.
		{ provide: APP_GUARD, useClass: AppThrottlerGuard },
		{ provide: APP_GUARD, useClass: ApiKeyGuard },
		// Then the signed in user: the order is rate limit, service key, access token. It must stay right after
		// ApiKeyGuard, because `@AllowAnonymous()` routes still need the key (spec 0005 AC-7).
		{ provide: APP_GUARD, useClass: AccessTokenGuard },
		// Then the permission the route asks for. It fails closed for a route that states none (spec 0006 child 0004).
		{ provide: APP_GUARD, useClass: PermissionGuard },
		// Interceptors run in the order listed on the way in, and in reverse on the way out.
		{ provide: APP_INTERCEPTOR, useClass: LoggerInterceptor },
		{ provide: APP_INTERCEPTOR, useClass: ResponseInterceptor },
	],
	exports: [PaginationService, AccessScopeService, StorageModule],
})
export class CommonModule {}
