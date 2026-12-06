// covers: spec 0007 child 0004 AC-5
import { Gateway } from '../../generated/prisma/client.js'
import { chooseGateway } from './chooseGateway.js'

const both = () => true
const stripeOnly = (gateway: Gateway) => gateway === Gateway.STRIPE

describe('chooseGateway', () => {
	it('picks Razorpay for an INR invoice when it is enabled and has an adapter', () => {
		expect(chooseGateway('INR', true, both)).toEqual({
			gateway: Gateway.RAZORPAY,
			reason: 'inr_razorpay_enabled',
		})
	})

	it.each([
		['a USD invoice', 'USD' as const, true, both],
		['Razorpay switched off', 'INR' as const, false, both],
		['no Razorpay adapter', 'INR' as const, true, stripeOnly],
	])('picks Stripe for %s', (_name, currency, enabled, has) => {
		expect(chooseGateway(currency, enabled, has)).toEqual({
			gateway: Gateway.STRIPE,
			reason: 'default_stripe',
		})
	})
})
