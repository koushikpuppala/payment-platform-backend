const TEST_DATABASE_NAME = 'app_test'

/**
 * The database the API tests run against: `TEST_DATABASE_URL` when it is set, otherwise `DATABASE_URL` with its
 * database name replaced by `app_test`. The tests empty their tables, so they never touch the development
 * database. Pass the value of `DATABASE_URL` as it is in `.env` or the environment.
 */
export const testDatabaseUrl = (env: Record<string, string | undefined>): string => {
	if (env.TEST_DATABASE_URL) return env.TEST_DATABASE_URL

	if (!env.DATABASE_URL) throw new Error('DATABASE_URL is not set.')

	const url = new URL(env.DATABASE_URL)

	url.pathname = `/${TEST_DATABASE_NAME}`

	return url.toString()
}
