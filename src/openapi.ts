// Writes openapi.json at the backend root. Run it with `pnpm openapi:generate` (it needs `nest build` first).
//
// It builds the app but never starts it: no `init()`, no `listen()`. Nothing connects to PostgreSQL or Redis
// (the Prisma client and the Redis client connect in their init hooks), so this runs in CI with no services up.
// instrument.js (Sentry) is not imported on purpose.
import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

// Fixed placeholder settings, so the output never depends on the machine or on a .env file.
Object.assign(process.env, {
	NODE_ENV: 'development',
	DATABASE_URL: 'postgresql://placeholder:placeholder@localhost:5432/placeholder',
	REDIS_URL: 'redis://localhost:6379',
	API_KEY: '',
	JWT_ACCESS_SECRET: 'openapi-placeholder-secret-0123456789abcdef',
	LOG_TO_FILE: 'false',
	ENABLE_SENTRY: 'false',
	SWAGGER_ENABLED: 'false',
})

// The app is imported after the settings above, because `Configuration` reads them when it is created.
const { NestFactory } = await import('@nestjs/core')
const { AppModule } = await import('./app.module.js')
const { configureApp } = await import('./bootstrap.js')
const { buildOpenApiDocument } = await import('./common/openapi/buildOpenApiDocument.js')
const { serializeOpenApiDocument } = await import('./common/openapi/sortKeys.js')

try {
	const app = await NestFactory.create(AppModule, { logger: false })

	configureApp(app)

	const file = resolve(import.meta.dirname, '..', 'openapi.json')

	writeFileSync(file, serializeOpenApiDocument(buildOpenApiDocument(app)))
	console.log(`Wrote ${file}`)

	// No app.close(): the app was never initialised, so there is nothing to shut down.
	process.exit(0)
} catch (error) {
	console.error('Could not generate openapi.json', error)
	process.exit(1)
}
