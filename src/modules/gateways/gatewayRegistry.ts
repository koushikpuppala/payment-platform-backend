import { Injectable } from '@nestjs/common'
import { Clock } from '../../common/clock/clock.js'
import { Configuration } from '../../config/configuration.js'
import { Gateway } from '../../generated/prisma/client.js'
import type { GatewayAdapter } from '../../types/gateway.js'
import { CashfreeAdapter } from './adapters/cashfree/cashfree.adapter.js'
import { RazorpayAdapter } from './adapters/razorpay/razorpay.adapter.js'
import { StripeAdapter } from './adapters/stripe/stripe.adapter.js'

/**
 * The adapters this deployment can use, one per provider. A provider with no keys has no adapter, so the
 * rest of the app asks `has` before it starts a payment. Tests replace this class with one holding a fake.
 */
@Injectable()
export class GatewayRegistry {
	private readonly adapters = new Map<Gateway, GatewayAdapter>()

	constructor(config: Configuration, clock: Clock) {
		if (config.stripeSecretKey)
			this.adapters.set(
				Gateway.STRIPE,
				new StripeAdapter(
					config.stripeSecretKey,
					config.gatewayTimeoutMs,
					config.stripeWebhookSecret,
				),
			)

		if (config.razorpayKeyId && config.razorpayKeySecret)
			this.adapters.set(
				Gateway.RAZORPAY,
				new RazorpayAdapter(
					config.razorpayKeyId,
					config.razorpayKeySecret,
					config.razorpayWebhookSecret,
				),
			)

		if (config.cashfreeClientId && config.cashfreeClientSecret)
			this.adapters.set(
				Gateway.CASHFREE,
				new CashfreeAdapter(
					config.cashfreeClientId,
					config.cashfreeClientSecret,
					config.cashfreeEnv,
					() => clock.now(),
				),
			)
	}

	has(gateway: Gateway): boolean {
		return this.adapters.has(gateway)
	}

	get(gateway: Gateway): GatewayAdapter {
		const adapter = this.adapters.get(gateway)

		if (!adapter) throw new Error(`No adapter is configured for ${gateway}`)

		return adapter
	}
}
