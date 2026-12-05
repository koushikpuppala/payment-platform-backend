import { Global, Module } from '@nestjs/common'
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core'
import { ThrottlerModule } from '@nestjs/throttler'
import type { Request } from 'express'
import { Configuration } from '../config/configuration.js'
import { GlobalExceptionFilter } from './filters/globalException.filter.js'
import { ApiKeyGuard } from './guards/apiKey.guard.js'
import { AppThrottlerGuard } from './guards/throttler.guard.js'
import { LoggerInterceptor } from './interceptors/logger.interceptor.js'
import { ResponseInterceptor } from './interceptors/response.interceptor.js'
import { PaginationService } from './service/pagination.service.js'
import { StorageModule } from './storage/storage.module.js'
import { perMinute, THROTTLE_TTL_MS } from './utils/throttle.js'

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

/** Wires the shared pieces into every request: filter, guard and interceptors run app wide. */
@Global()
@Module({
	imports: [
		StorageModule,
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
						skipIf: context =>
							READ_METHODS.has(context.switchToHttp().getRequest<Request>().method),
					},
				],
			}),
		}),
	],
	providers: [
		PaginationService,
		{ provide: APP_FILTER, useClass: GlobalExceptionFilter },
		// The rate limit runs before the API key check, so guessing keys is slowed down too.
		{ provide: APP_GUARD, useClass: AppThrottlerGuard },
		{ provide: APP_GUARD, useClass: ApiKeyGuard },
		// Interceptors run in the order listed on the way in, and in reverse on the way out.
		{ provide: APP_INTERCEPTOR, useClass: LoggerInterceptor },
		{ provide: APP_INTERCEPTOR, useClass: ResponseInterceptor },
	],
	exports: [PaginationService, StorageModule],
})
export class CommonModule {}
