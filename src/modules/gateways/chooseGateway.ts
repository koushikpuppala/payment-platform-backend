import { Currency, Gateway } from '../../generated/prisma/client.js'
import type { GatewayChoice } from '../../types/gateway.js'

/**
 * Which gateway takes a new attempt (spec 0007 child 0004 AC-5). Until row 17 adds weighted routing, an INR invoice
 * goes to Razorpay when an admin has switched it on and its adapter exists, and everything else goes to Stripe.
 * Stripe's own switch is ignored until row 17. Pure, so it is easy to test. Row 17 replaces this body.
 */
export const chooseGateway = (
	currency: Currency,
	razorpayEnabled: boolean,
	has: (gateway: Gateway) => boolean,
): GatewayChoice => {
	if (currency === Currency.INR && razorpayEnabled && has(Gateway.RAZORPAY))
		return { gateway: Gateway.RAZORPAY, reason: 'inr_razorpay_enabled' }

	return { gateway: Gateway.STRIPE, reason: 'default_stripe' }
}
