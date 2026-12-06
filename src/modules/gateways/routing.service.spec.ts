// covers: spec 0008 B-AC-2, B-AC-4
import type { Clock } from '../../common/clock/clock.js'
import type { Random } from '../../common/random/random.js'
import { Gateway } from '../../generated/prisma/client.js'
import type { Prisma } from '../../generated/prisma/client.js'
import type { GatewayRegistry } from './gatewayRegistry.js'
import { DOWN_COOLDOWN_MS, RoutingService } from './routing.service.js'

const config = (gateway: Gateway, weight: number) => ({ gateway, enabled: true, weight })

const build = (options: {
	configs: { gateway: Gateway; enabled: boolean; weight: number }[]
	down?: Gateway[]
	lastFailureAt?: Date
	now?: Date
	adapters?: Gateway[]
	rolls?: number[]
}) => {
	const rolls = [...(options.rolls ?? [0.5])]
	const random = { next: () => rolls.shift() ?? 0.5 } as Random
	const adapters = new Set(options.adapters ?? [Gateway.STRIPE, Gateway.RAZORPAY, Gateway.CASHFREE])
	const registry = {
		has: (gateway: Gateway) => adapters.has(gateway),
	} as unknown as GatewayRegistry
	const tx = {
		gatewayConfig: { findMany: async () => options.configs.filter(c => c.enabled && c.weight > 0) },
		gatewayHealth: {
			findMany: async () =>
				(options.down ?? []).map(gateway => ({
					gateway,
					lastFailureAt: options.lastFailureAt ?? null,
				})),
		},
	} as unknown as Prisma.TransactionClient

	return {
		service: new RoutingService(registry, random, {
			now: () => options.now ?? new Date('2026-12-06T12:00:00Z'),
		} as Clock),
		tx,
		random,
	}
}

describe('RoutingService.pick', () => {
	it('sends anything that is not INR to Stripe, whatever the settings', async () => {
		const { service, tx } = build({
			configs: [config(Gateway.RAZORPAY, 100), config(Gateway.CASHFREE, 100)],
		})

		expect(await service.pick(tx, 'USD')).toMatchObject({
			gateway: Gateway.STRIPE,
			reason: 'international_stripe',
		})
	})

	it('answers unavailable for USD without a Stripe adapter, and for INR with nothing eligible', async () => {
		await expect(
			build({ configs: [], adapters: [Gateway.RAZORPAY] }).service.pick(
				build({ configs: [] }).tx,
				'USD',
			),
		).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' })

		const none = build({ configs: [] })

		await expect(none.service.pick(none.tx, 'INR')).rejects.toMatchObject({
			code: 'SERVICE_UNAVAILABLE',
		})
	})

	it('picks by weight with the roll, and records the weights and the roll', async () => {
		const configs = [
			config(Gateway.STRIPE, 20),
			config(Gateway.RAZORPAY, 30),
			config(Gateway.CASHFREE, 50),
		]
		const at = async (roll: number) => {
			const { service, tx } = build({ configs, rolls: [roll] })

			return service.pick(tx, 'INR')
		}

		expect((await at(0)).gateway).toBe(Gateway.CASHFREE)
		expect((await at(0.5)).gateway).toBe(Gateway.RAZORPAY)
		expect((await at(0.999)).gateway).toBe(Gateway.STRIPE)
		expect(await at(0.5)).toMatchObject({
			reason: 'weighted',
			weights: { stripe: 20, razorpay: 30, cashfree: 50 },
			roll: 50,
		})
	})

	it('follows the weights over 10,000 seeded rolls to within 3 percent', async () => {
		const configs = [
			config(Gateway.STRIPE, 20),
			config(Gateway.RAZORPAY, 30),
			config(Gateway.CASHFREE, 50),
		]
		// A small deterministic generator, so the test never flakes.
		let seed = 123456789
		const next = () => {
			seed = (seed * 1664525 + 1013904223) % 4294967296

			return seed / 4294967296
		}
		const { service, tx, random } = build({ configs })

		random.next = next

		const counts: Record<string, number> = {}

		for (let i = 0; i < 10_000; i += 1) {
			const { gateway } = await service.pick(tx, 'INR')

			counts[gateway] = (counts[gateway] ?? 0) + 1
		}

		expect(Math.abs((counts.STRIPE ?? 0) / 100 - 20)).toBeLessThan(3)
		expect(Math.abs((counts.RAZORPAY ?? 0) / 100 - 30)).toBeLessThan(3)
		expect(Math.abs((counts.CASHFREE ?? 0) / 100 - 50)).toBeLessThan(3)
	})

	it('never picks a disabled gateway, a gateway that is down, or one with no adapter', async () => {
		const { service, tx } = build({
			configs: [
				{ gateway: Gateway.STRIPE, enabled: false, weight: 0 },
				config(Gateway.RAZORPAY, 50),
				config(Gateway.CASHFREE, 50),
			],
			down: [Gateway.RAZORPAY],
			adapters: [Gateway.STRIPE, Gateway.RAZORPAY, Gateway.CASHFREE],
			rolls: [0, 0.4, 0.99],
		})

		for (let i = 0; i < 3; i += 1)
			expect((await service.pick(tx, 'INR')).gateway).toBe(Gateway.CASHFREE)

		const noAdapter = build({
			configs: [config(Gateway.RAZORPAY, 50), config(Gateway.STRIPE, 50)],
			adapters: [Gateway.STRIPE],
			rolls: [0, 0.99],
		})

		expect((await noAdapter.service.pick(noAdapter.tx, 'INR')).gateway).toBe(Gateway.STRIPE)
		expect((await noAdapter.service.pick(noAdapter.tx, 'INR')).gateway).toBe(Gateway.STRIPE)
	})

	it('gives a down gateway one new attempt again after the cool off, and not before', async () => {
		const configs = [config(Gateway.RAZORPAY, 100)]
		const failedAt = new Date('2026-12-06T12:00:00Z')
		const soon = build({
			configs,
			down: [Gateway.RAZORPAY],
			lastFailureAt: failedAt,
			now: new Date(failedAt.getTime() + DOWN_COOLDOWN_MS - 1),
		})

		await expect(soon.service.pick(soon.tx, 'INR')).rejects.toMatchObject({
			code: 'SERVICE_UNAVAILABLE',
		})

		const later = build({
			configs,
			down: [Gateway.RAZORPAY],
			lastFailureAt: failedAt,
			now: new Date(failedAt.getTime() + DOWN_COOLDOWN_MS),
		})

		expect(await later.service.pick(later.tx, 'INR')).toMatchObject({ gateway: Gateway.RAZORPAY })
	})
})
