import { execFileSync } from 'node:child_process'
import pg from 'pg'
import { loadEnv } from 'vite'
import { testDatabaseUrl } from './testDatabase.js'

/**
 * Runs once before the API tests: creates the test database if it is missing, and applies every migration to
 * it. Needs PostgreSQL running (`docker compose up -d --wait`) and a user that may create databases.
 */
export default async () => {
	const env = { ...loadEnv('test', process.cwd(), ''), ...process.env }
	const url = testDatabaseUrl(env)
	const name = decodeURIComponent(new URL(url).pathname.slice(1))

	// Connect to the server's own `postgres` database, because the test database may not exist yet.
	const admin = new URL(url)

	admin.pathname = '/postgres'

	const client = new pg.Client({ connectionString: admin.toString() })

	await client.connect()

	try {
		const found = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [name])

		// A database name cannot be a query parameter, so it is quoted as an identifier instead.
		if (found.rowCount === 0) await client.query(`CREATE DATABASE "${name.replaceAll('"', '""')}"`)
	} finally {
		await client.end()
	}

	execFileSync('./node_modules/.bin/prisma', ['migrate', 'deploy'], {
		env: { ...process.env, DATABASE_URL: url },
		stdio: 'inherit',
	})
}
