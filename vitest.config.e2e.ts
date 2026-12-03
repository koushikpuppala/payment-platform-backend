import { loadEnv } from 'vite'
import { defineConfig } from 'vitest/config'

export default defineConfig({
	resolve: { tsconfigPaths: true },
	test: {
		globals: true,
		root: './',
		include: ['**/*.e2e-spec.ts'],
		// Reads .env (and the real environment) so the tests use the same database as `pnpm start:dev`.
		env: {
			...loadEnv('test', process.cwd(), ''),
			// Quiet and predictable: no log files, no API key, audit log on. Rate limiting is off here so the
			// tests do not trip over each other; test/security.e2e-spec.ts turns it on for its own tests.
			LOG_LEVEL: 'error',
			LOG_TO_FILE: 'false',
			API_KEY: '',
			AUDIT_LOG_ENABLED: 'true',
			THROTTLE_ENABLED: 'false',
		},
		// Every test file shares one database, so run them one after another.
		fileParallelism: false,
	},
})
