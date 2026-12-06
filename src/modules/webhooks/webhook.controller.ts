import { Controller, HttpCode, Post, type RawBodyRequest, Req } from '@nestjs/common'
import { ApiOperation, ApiTags } from '@nestjs/swagger'
import { SkipThrottle } from '@nestjs/throttler'
import type { Request } from 'express'
import { Message } from '../../common/decorators/message.decorator.js'
import { Public } from '../../common/decorators/public.decorator.js'
import { ApiNullEnvelope } from '../../common/openapi/decorators/apiEnvelope.decorator.js'
import { ApiStandardErrors } from '../../common/openapi/decorators/apiStandardErrors.decorator.js'
import { Gateway } from '../../generated/prisma/client.js'
import type { GatewayHeaders } from '../../types/gateway.js'
import { WebhookService } from './webhook.service.js'

// The headers an adapter may read, with lower case names and a single text value each.
const headersOf = (request: Request): GatewayHeaders =>
	Object.fromEntries(
		Object.entries(request.headers).map(([name, value]) => [
			name.toLowerCase(),
			Array.isArray(value) ? value[0] : value,
		]),
	)

/**
 * Where the payment providers tell us what happened. Public (no API key, no user) and unthrottled: the provider
 * signature, checked on the exact bytes received, is the only guard.
 */
@Controller('webhooks')
@ApiTags('Webhooks')
export class WebhookController {
	constructor(private readonly webhooks: WebhookService) {}

	@Post('stripe')
	@HttpCode(200)
	@Public()
	@SkipThrottle({ default: true, write: true })
	@Message('Webhook received.')
	@ApiOperation({
		summary: 'Stripe webhook',
		description:
			'Called by Stripe. The `stripe-signature` header is checked against the exact request bytes. A missing, wrong or stale signature answers 400 and changes nothing. A repeated event answers 200 and changes nothing.',
	})
	@ApiNullEnvelope()
	@ApiStandardErrors({ public: true, unthrottled: true })
	async stripe(@Req() request: RawBodyRequest<Request>) {
		return this.webhooks.handle(Gateway.STRIPE, request.rawBody, headersOf(request))
	}

	@Post('cashfree')
	@HttpCode(200)
	@Public()
	@SkipThrottle({ default: true, write: true })
	@Message('Webhook received.')
	@ApiOperation({
		summary: 'Cashfree webhook',
		description:
			'Called by Cashfree. `x-webhook-signature` is the base64 HMAC SHA256 of `x-webhook-timestamp` plus the exact request bytes, and the timestamp must be within five minutes. A missing or wrong signature answers 400 and changes nothing. A repeated event answers 200 and changes nothing.',
	})
	@ApiNullEnvelope()
	@ApiStandardErrors({ public: true, unthrottled: true })
	async cashfree(@Req() request: RawBodyRequest<Request>) {
		return this.webhooks.handle(Gateway.CASHFREE, request.rawBody, headersOf(request))
	}

	@Post('razorpay')
	@HttpCode(200)
	@Public()
	@SkipThrottle({ default: true, write: true })
	@Message('Webhook received.')
	@ApiOperation({
		summary: 'Razorpay webhook',
		description:
			'Called by Razorpay. The `X-Razorpay-Signature` header is the HMAC SHA256 of the exact request bytes. A missing or wrong signature answers 400 and changes nothing. A repeated event answers 200 and changes nothing.',
	})
	@ApiNullEnvelope()
	@ApiStandardErrors({ public: true, unthrottled: true })
	async razorpay(@Req() request: RawBodyRequest<Request>) {
		return this.webhooks.handle(Gateway.RAZORPAY, request.rawBody, headersOf(request))
	}
}
