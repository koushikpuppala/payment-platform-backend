import {
	type CanActivate,
	type ExecutionContext,
	Injectable,
	UnauthorizedException,
} from '@nestjs/common'
import { Reflector } from '@nestjs/core'
import type { Request } from 'express'
import { Configuration } from '../../config/configuration.js'
import { requestContextStorage } from '../context/requestContext.js'
import { IS_PUBLIC_KEY } from '../decorators/public.decorator.js'
import { matchesApiKey } from '../utils/apiKey.js'

/**
 * Example guard. When API_KEY is set, every route needs the header `x-api-key`, except routes marked
 * with @Public(). When API_KEY is empty the guard lets everything through, which suits local development.
 * Replace it with real authentication (sessions, JWT, OAuth) for a real project.
 */
@Injectable()
export class ApiKeyGuard implements CanActivate {
	constructor(
		private readonly reflector: Reflector,
		private readonly config: Configuration,
	) {}

	canActivate(context: ExecutionContext): boolean {
		const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
			context.getHandler(),
			context.getClass(),
		])

		if (isPublic) return true

		// The audit log records this as the actor of any change made during the request.
		const store = requestContextStorage.getStore()

		if (!this.config.apiKey) {
			if (store) store.actor = 'anonymous'

			return true
		}

		const sent = context.switchToHttp().getRequest<Request>().header('x-api-key') ?? ''

		if (!matchesApiKey(sent, this.config.apiKey))
			throw new UnauthorizedException('Invalid API key.')

		if (store) store.actor = 'api-key'

		return true
	}
}
