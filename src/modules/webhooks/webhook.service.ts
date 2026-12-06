import { Injectable } from '@nestjs/common'
import { AppException } from '../../common/errors/appException.js'
import type { Gateway } from '../../generated/prisma/client.js'
import type { GatewayHeaders } from '../../types/gateway.js'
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

	/** Checks the signature of `gateway`'s webhook, then applies the event. A bad signature changes nothing. */
	async handle(
		gateway: Gateway,
		rawBody: Buffer | undefined,
		headers: GatewayHeaders,
	): Promise<null> {
		if (!this.gateways.has(gateway))
			throw new AppException(
				'SERVICE_UNAVAILABLE',
				'This payment method is not available right now.',
			)

		const event = rawBody ? this.gateways.get(gateway).verifyWebhook(rawBody, headers) : null

		if (!event)
			throw new AppException('WEBHOOK_SIGNATURE_INVALID', 'The webhook signature is not valid.')

		await this.processing.process(gateway, event)

		return null
	}
}
