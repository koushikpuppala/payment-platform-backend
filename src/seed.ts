// Puts the reference rows in place: the three roles, and one gateway config and health row per gateway.
// Run it with `pnpm db:seed` (it needs `nest build` first, which the script does). Compiled code on purpose: `tsx` is
// not in the production image (spec 0001, rule 22). Safe to run any number of times: a row that exists is left as it is.
//
// Register cannot work without the `customer` role, so run this once on every new database (local, staging, production).
// The permission list, the first admin and demo data are added to this script by the rows that own them.
import './loadEnv.js'
import { Configuration } from './config/configuration.js'
import { DatabaseService } from './database/database.service.js'
import { seedReferenceData } from './database/seedReferenceData.js'

const db = new DatabaseService(new Configuration())

try {
	await db.$connect()
	await seedReferenceData(db)
	console.log('Reference data is in place.')
} catch (error) {
	console.error('Could not seed the reference data', error)
	process.exitCode = 1
} finally {
	await db.$disconnect()
}
