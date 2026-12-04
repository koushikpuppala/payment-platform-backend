import type { DatabaseService } from '../src/database/database.service.js'

/**
 * Empties every table in the test database, so a test starts from a known state. Add the reference rows that
 * every test needs (roles and permissions, once they exist) at the end, so no test has to remember them.
 */
export const resetDatabase = async (db: DatabaseService): Promise<void> => {
	const tables = await db.$queryRaw<{ tablename: string }[]>`
		SELECT tablename FROM pg_tables
		WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`

	if (tables.length === 0) return

	const names = tables.map(({ tablename }) => `"${tablename}"`).join(', ')

	await db.$executeRawUnsafe(`TRUNCATE TABLE ${names} RESTART IDENTITY CASCADE`)
}
