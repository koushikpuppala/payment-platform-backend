import type { DatabaseService } from '../src/database/database.service.js'
import { seedReferenceData } from '../src/database/seedReferenceData.js'

/**
 * Empties every table in the test database, then adds the reference rows every test needs (the three roles and the
 * gateway rows, see `seedReferenceData`), so no test has to remember them. Permissions are added here once row 10
 * seeds them. Running it twice leaves the same rows.
 */
export const resetDatabase = async (db: DatabaseService): Promise<void> => {
	const tables = await db.$queryRaw<{ tablename: string }[]>`
		SELECT tablename FROM pg_tables
		WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`

	if (tables.length > 0) {
		const names = tables.map(({ tablename }) => `"${tablename}"`).join(', ')

		await db.$executeRawUnsafe(`TRUNCATE TABLE ${names} RESTART IDENTITY CASCADE`)
	}

	await seedReferenceData(db)
}
