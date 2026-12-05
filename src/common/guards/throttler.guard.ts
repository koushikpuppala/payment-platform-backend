import { type ExecutionContext, Injectable } from '@nestjs/common'
import { ThrottlerGuard, type ThrottlerLimitDetail } from '@nestjs/throttler'
import type { Response } from 'express'
import { AppException } from '../errors/appException.js'

/**
 * The stock rate limit guard with our error: a 429 with the code RATE_LIMITED and a plain `Retry-After`
 * header. The stock guard sends `Retry-After-write` for the named `write` throttler, which no client reads.
 */
@Injectable()
export class AppThrottlerGuard extends ThrottlerGuard {
	protected override async throwThrottlingException(
		context: ExecutionContext,
		detail: ThrottlerLimitDetail,
	): Promise<void> {
		const seconds = Math.max(1, Math.ceil(detail.timeToBlockExpire))

		context.switchToHttp().getResponse<Response>().setHeader('Retry-After', String(seconds))

		throw new AppException('RATE_LIMITED', 'Too many requests. Please try again shortly.')
	}
}
