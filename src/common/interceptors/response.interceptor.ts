import {
	type CallHandler,
	type ExecutionContext,
	Injectable,
	type NestInterceptor,
} from '@nestjs/common'
import { Reflector } from '@nestjs/core'
import type { Request, Response } from 'express'
import type { Observable } from 'rxjs'
import { map } from 'rxjs/operators'
import type { ApiResponse, Paginated } from '../../types/api.js'
import { RESPONSE_MESSAGE_KEY } from '../decorators/message.decorator.js'

const DEFAULT_MESSAGES: Record<string, string> = {
	GET: 'Data fetched successfully.',
	POST: 'Created successfully.',
	PUT: 'Updated successfully.',
	PATCH: 'Updated successfully.',
	DELETE: 'Deleted successfully.',
}

const isPaginated = (data: unknown): data is Paginated<unknown> =>
	typeof data === 'object' &&
	data !== null &&
	'data' in data &&
	Array.isArray(data.data) &&
	'pagination' in data

/**
 * Wraps whatever a controller returns in the standard response body, so the client always gets
 * `{ message, statusCode, timestamp, endpoint, result, count, pagination }`.
 */
@Injectable()
export class ResponseInterceptor implements NestInterceptor<unknown, ApiResponse> {
	constructor(private readonly reflector: Reflector) {}

	intercept(context: ExecutionContext, next: CallHandler): Observable<ApiResponse> {
		const http = context.switchToHttp()
		const request = http.getRequest<Request>()
		const response = http.getResponse<Response>()

		const custom = this.reflector.getAllAndOverride<string | undefined>(RESPONSE_MESSAGE_KEY, [
			context.getHandler(),
			context.getClass(),
		])

		return next.handle().pipe(
			map((data: unknown): ApiResponse => {
				const body: ApiResponse = {
					message: custom ?? DEFAULT_MESSAGES[request.method] ?? 'Request successful.',
					statusCode: response.statusCode,
					timestamp: new Date().toISOString(),
					endpoint: `${request.method} ${request.originalUrl}`,
					requestId: request.requestId,
				}

				if (isPaginated(data))
					return {
						...body,
						result: data.data,
						count: data.pagination.total,
						pagination: data.pagination,
					}

				// Nothing returned: no `result`. An explicit `null` (sign out) is an answer, so it is kept.
				if (data === undefined) return body

				if (data === null) return { ...body, result: null }

				return Array.isArray(data)
					? { ...body, result: data, count: data.length }
					: { ...body, result: data }
			}),
		)
	}
}
