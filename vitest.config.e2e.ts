import { loadEnv } from 'vite'
import { defineConfig } from 'vitest/config'
import { testDatabaseUrl } from './test/testDatabase.js'

const loaded = { ...loadEnv('test', process.cwd(), ''), ...process.env }

export default defineConfig({
	resolve: { tsconfigPaths: true },
	test: {
		globals: true,
		root: './',
		include: ['**/*.e2e-spec.ts'],
		// Creates the test database and applies the migrations to it, once, before the first test file.
		globalSetup: ['./test/globalSetup.ts'],
		// Reads .env (and the real environment), but points DATABASE_URL at the separate test database (app_test),
		// because the tests empty their tables.
		env: {
			...loadEnv('test', process.cwd(), ''),
			DATABASE_URL: testDatabaseUrl(loaded),
			TZ: 'UTC',
			// Quiet and predictable: no log files, no API key, audit log on. Rate limiting is off here so the
			// tests do not trip over each other; test/security.e2e-spec.ts turns it on for its own tests.
			LOG_LEVEL: 'error',
			LOG_TO_FILE: 'false',
			API_KEY: '',
			// A fixed fake secret, long enough for the production check, so sign in tokens work in every test.
			JWT_ACCESS_SECRET: 'e2e-only-access-secret-0123456789abcdef0123456789',
			AUDIT_LOG_ENABLED: 'true',
			THROTTLE_ENABLED: 'false',
		},
		// Every test file shares one database, so run them one after another.
		fileParallelism: false,
	},
})
