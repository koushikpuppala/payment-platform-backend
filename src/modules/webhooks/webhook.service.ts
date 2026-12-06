import { Injectable } from '@nestjs/common'
import { AppException } from '../../common/errors/appException.js'
import { Gateway } from '../../generated/prisma/client.js'
import { GatewayRegistry } from '../gateways/gatewayRegistry.js'
import { PaymentProcessingService } from '../payments/paymentProcessing.service.js'

/**
 * Checks and applies a provider webhook (spec 0006 child 0003). The signature is the only guard: nothing is
 * stored until it passes, and a bad one answers 400 with no change.
 */
@Injectable()
export class WebhookService {
	constructor(
		private readonly gateways: GatewayRegistry,
		private readonly processing: PaymentProcessingService,
	) {}

	async handleStripe(rawBody: Buffer | undefined, signature: string | undefined): Promise<null> {
		if (!this.gateways.has(Gateway.STRIPE))
			throw new AppException('SERVICE_UNAVAILABLE', 'Card payments are not available right now.')

		const event = rawBody
			? this.gateways.get(Gateway.STRIPE).verifyWebhook(rawBody, signature)
			: null

		if (!event)
			throw new AppException('WEBHOOK_SIGNATURE_INVALID', 'The webhook signature is not valid.')

		await this.processing.process(Gateway.STRIPE, event)

		return null
	}
}
