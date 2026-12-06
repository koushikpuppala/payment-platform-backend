import { type ExecutionContext, Injectable } from '@nestjs/common'
import { ThrottlerGuard, type ThrottlerLimitDetail } from '@nestjs/throttler'
import type { Response } from 'express'
import type { RequestInfo } from '../../types/request.js'
import { AppException } from '../errors/appException.js'
import { rateLimitKey } from '../utils/rateLimitKey.js'

/**
 * The stock rate limit guard with our error: a 429 with the code RATE_LIMITED and a plain `Retry-After`
 * header. The stock guard sends `Retry-After-write` for the named `write` throttler, which no client reads.
 */
@Injectable()
export class AppThrottlerGuard extends ThrottlerGuard {
	/**
	 * Limits count per client address as decided by `createTrustedContextMiddleware`: the browser's address when
	 * the Next server vouches for it with the service key, else the socket address. Without this every customer
	 * would share the Next server's address and one bucket (spec 0005 AC-14). The address is then reduced by
	 * `rateLimitKey` (IPv4 mapped IPv6 as IPv4, other IPv6 as its /64), so one network cannot get a fresh budget per
	 * address (AC-13). The `req.ip` fallback gets the same reduction.
	 */
	protected override async getTracker(req: Record<string, unknown>): Promise<string> {
		const context = req.context as RequestInfo | undefined

		return rateLimitKey(context?.clientIp || String(req.ip ?? ''))
	}

	protected override async throwThrottlingException(
		context: ExecutionContext,
		detail: ThrottlerLimitDetail,
	): Promise<void> {
		const seconds = Math.max(1, Math.ceil(detail.timeToBlockExpire))

		context.switchToHttp().getResponse<Response>().setHeader('Retry-After', String(seconds))

		throw new AppException('RATE_LIMITED', 'Too many requests. Please try again shortly.')
	}
}
