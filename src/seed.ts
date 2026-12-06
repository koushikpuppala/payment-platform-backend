// Puts the reference rows in place: the three roles, the permission keys and grants, and one gateway config and health row per gateway.
// Run it with `pnpm db:seed` (it needs `nest build` first, which the script does). Compiled code on purpose: `tsx` is
// not in the production image (spec 0001, rule 22). Safe to run any number of times: a row that exists is left as it is.
//
// Register cannot work without the `customer` role, so run this once on every new database (local, staging, production).
// SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD add the first admin, SEED_DEMO_DATA adds demo data (never in production).
import './loadEnv.js'
import { Configuration } from './config/configuration.js'
import { DatabaseService } from './database/database.service.js'
import { seedAdmin, seedDemoData } from './database/seedDemoData.js'
import { seedReferenceData } from './database/seedReferenceData.js'

// A command line tool: it prints to the terminal on purpose, so it uses `console.log` and not `LoggerService`.
const config = new Configuration()
const db = new DatabaseService(config)

try {
	await db.$connect()
	await seedReferenceData(db)
	console.log('Reference data is in place.')

	if (config.seedAdminEmail || config.seedAdminPassword) {
		if (!(config.seedAdminEmail && config.seedAdminPassword))
			throw new Error('Set both SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD, or neither')

		await seedAdmin(db, { email: config.seedAdminEmail, password: config.seedAdminPassword })
		console.log('The first admin is in place.')
	}

	if (config.seedDemoData) {
		await seedDemoData(db, { password: config.seedDemoPassword, production: config.production })
		console.log('Demo data is in place.')
	}
} catch (error) {
	console.error('Could not seed the reference data', error)
	process.exitCode = 1
} finally {
	await db.$disconnect()
}
