import { Gateway, GatewayHealthStatus } from '../generated/prisma/client.js'
import type { DatabaseService } from './database.service.js'

const ROLE_NAMES = ['customer', 'staff', 'admin']

// Stripe is the one gateway that starts switched on. Razorpay and Cashfree are enabled by an admin once their keys
// are set, so they start off with no traffic (a gateway that is enabled must have a weight above 0).
const GATEWAY_DEFAULTS = [
	{ gateway: Gateway.STRIPE, enabled: true, weight: 100 },
	{ gateway: Gateway.RAZORPAY, enabled: false, weight: 0 },
	{ gateway: Gateway.CASHFREE, enabled: false, weight: 0 },
]

/**
 * Adds the rows the application cannot run without: the three roles, one `gateway_configs` row and one
 * `gateway_health` row per gateway. Safe to run any number of times, and safe to run in two places at once (two app
 * copies starting together): a row that exists is left exactly as it is, so running this again never undoes a weight
 * or a flag that an admin changed. The permission list, the first admin and any demo data are not reference data and
 * belong to the features that own them.
 *
 * Each table is filled with one `INSERT ... ON CONFLICT DO NOTHING` (`createMany` with `skipDuplicates`). Do not
 * change this back to `upsert` with an empty `update`: with nothing to update, Prisma sends a `SELECT` and then an
 * `INSERT`, and two seeds can both pass the `SELECT` and then collide on the unique index.
 *
 * `test/resetDatabase.ts` calls it after emptying the tables, and the compiled seed script calls it too (spec 0001, rule 22).
 */
export const seedReferenceData = async (db: DatabaseService): Promise<void> => {
	await db.$transaction(async tx => {
		await tx.role.createMany({ data: ROLE_NAMES.map(name => ({ name })), skipDuplicates: true })
		await tx.gatewayConfig.createMany({ data: GATEWAY_DEFAULTS, skipDuplicates: true })
		await tx.gatewayHealth.createMany({
			data: GATEWAY_DEFAULTS.map(({ gateway }) => ({
				gateway,
				status: GatewayHealthStatus.HEALTHY,
			})),
			skipDuplicates: true,
		})
	})
}
