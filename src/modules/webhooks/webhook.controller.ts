import { Controller, Headers, HttpCode, Post, type RawBodyRequest, Req } from '@nestjs/common'
import { ApiOperation, ApiTags } from '@nestjs/swagger'
import { SkipThrottle } from '@nestjs/throttler'
import type { Request } from 'express'
import { Message } from '../../common/decorators/message.decorator.js'
import { Public } from '../../common/decorators/public.decorator.js'
import { ApiNullEnvelope } from '../../common/openapi/decorators/apiEnvelope.decorator.js'
import { ApiStandardErrors } from '../../common/openapi/decorators/apiStandardErrors.decorator.js'
import { WebhookService } from './webhook.service.js'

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
	@SkipThrottle()
	@Message('Webhook received.')
	@ApiOperation({
		summary: 'Stripe webhook',
		description:
			'Called by Stripe. The `stripe-signature` header is checked against the exact request bytes. A missing, wrong or stale signature answers 400 and changes nothing. A repeated event answers 200 and changes nothing.',
	})
	@ApiNullEnvelope()
	@ApiStandardErrors({ public: true, unthrottled: true })
	async stripe(
		@Req() request: RawBodyRequest<Request>,
		@Headers('stripe-signature') signature: string | undefined,
	) {
		return this.webhooks.handleStripe(request.rawBody, signature)
	}
}
