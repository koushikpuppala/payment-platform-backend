import { Injectable } from '@nestjs/common'
import { Clock } from '../../common/clock/clock.js'
import { AppException } from '../../common/errors/appException.js'
import { Random } from '../../common/random/random.js'
import {
	Currency,
	Gateway,
	GatewayHealthStatus,
	type Prisma,
} from '../../generated/prisma/client.js'
import type { GatewayChoice } from '../../types/gateway.js'
import { GatewayRegistry } from './gatewayRegistry.js'

/** A `down` gateway gets one new attempt again after this long without a failure (a half open probe). A success resets it, a failure restarts the wait. */
export const DOWN_COOLDOWN_MS = 60_000

const NAMES = { STRIPE: 'stripe', RAZORPAY: 'razorpay', CASHFREE: 'cashfree' } as const

/**
 * Which gateway takes a new attempt (spec 0008 B-AC-2). Anything that is not an INR invoice goes to Stripe, always. An
 * INR invoice goes to one of the enabled, healthy gateways that have an adapter, chosen at random by weight. The
 * currency is the invoice's own, never a value from the browser. The settings are read inside the caller's
 * transaction, never cached (spec 0001 rule 14).
 */
@Injectable()
export class RoutingService {
	constructor(
		private readonly gateways: GatewayRegistry,
		private readonly random: Random,
		private readonly clock: Clock,
	) {}

	async pick(tx: Prisma.TransactionClient, currency: Currency): Promise<GatewayChoice> {
		if (currency !== Currency.INR) {
			if (!this.gateways.has(Gateway.STRIPE)) throw this.unavailable()

			return { gateway: Gateway.STRIPE, reason: 'international_stripe', weights: {}, roll: null }
		}

		// One after the other: two queries at once on one transaction connection are deprecated in pg.
		const configs = await tx.gatewayConfig.findMany({ where: { enabled: true, weight: { gt: 0 } } })
		const health = await tx.gatewayHealth.findMany({ where: { status: GatewayHealthStatus.DOWN } })
		const now = this.clock.now().getTime()
		const down = new Set(
			health
				.filter(row => !row.lastFailureAt || now - row.lastFailureAt.getTime() < DOWN_COOLDOWN_MS)
				.map(row => row.gateway),
		)
		const eligible = configs
			.filter(config => this.gateways.has(config.gateway) && !down.has(config.gateway))
			.sort((a, b) => a.gateway.localeCompare(b.gateway))
		const total = eligible.reduce((sum, config) => sum + config.weight, 0)

		if (eligible.length === 0 || total === 0) throw this.unavailable()

		const roll = this.random.next() * total
		let upTo = 0
		let chosen = eligible[eligible.length - 1]

		for (const config of eligible) {
			upTo += config.weight

			if (roll < upTo) {
				chosen = config

				break
			}
		}

		return {
			gateway: (chosen as (typeof eligible)[number]).gateway,
			reason: 'weighted',
			weights: Object.fromEntries(eligible.map(c => [NAMES[c.gateway], c.weight])),
			roll: Math.round(roll * 1000) / 1000,
		}
	}

	private unavailable() {
		return new AppException('SERVICE_UNAVAILABLE', 'Card payments are not available right now.')
	}
}
