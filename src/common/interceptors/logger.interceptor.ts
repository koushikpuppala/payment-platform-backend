import {
	type CallHandler,
	type ExecutionContext,
	Injectable,
	type NestInterceptor,
} from '@nestjs/common'
import type { Request, Response } from 'express'
import type { Observable } from 'rxjs'
import { tap } from 'rxjs/operators'
import { LoggerService } from '../logger/logger.service.js'

/** Logs one line per successful request: method, path, status and how long it took. */
@Injectable()
export class LoggerInterceptor implements NestInterceptor {
	constructor(private readonly logger: LoggerService) {}

	intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
		const http = context.switchToHttp()
		const request = http.getRequest<Request>()
		const response = http.getResponse<Response>()

		// Health checks run every few seconds; logging them would only add noise.
		if (request.originalUrl.startsWith('/api/health')) return next.handle()

		return next.handle().pipe(
			tap(() => {
				const ms = Date.now() - (request.startTime ?? Date.now())

				this.logger.info(
					`${request.method} ${request.originalUrl} ${response.statusCode} ${ms}ms`,
					'HTTP',
				)
			}),
		)
	}
}
