import { Injectable } from '@nestjs/common'
import { parseTrustProxy } from '../common/utils/trustProxy.js'
import type { LogLevel } from '../types/logger.js'

const LOG_LEVELS: LogLevel[] = ['debug', 'info', 'warn', 'error']

/**
 * Every setting the app reads from the environment, read once and typed.
 * Add a setting here (and to .env.example) instead of reading process.env in other files.
 */
@Injectable()
export class Configuration {
	readonly production = process.env.NODE_ENV === 'production'
	readonly port = this.number('PORT', 8080)
	readonly origin = this.get('ORIGIN', 'http://localhost:3000').split(',')
	readonly databaseUrl = this.required('DATABASE_URL')
	readonly redisUrl = this.get('REDIS_URL', 'redis://localhost:6379')
	readonly apiKey = this.optional('API_KEY')
	readonly trustProxy = parseTrustProxy(process.env.TRUST_PROXY)
	readonly storageDir = this.get('STORAGE_DIR', 'storage')

	// Logging: always on. LOG_TO_FILE only decides whether it also writes rotating files.
	readonly logLevel = this.logLevelFrom(process.env.LOG_LEVEL)
	readonly logDir = this.get('LOG_DIR', 'logs')
	readonly logToFile = this.boolean('LOG_TO_FILE', true)

	// Audit log: who changed what. One switch turns the database table and the audit file on or off.
	readonly auditLogEnabled = this.boolean('AUDIT_LOG_ENABLED', true)

	// Security.
	readonly throttleEnabled = this.boolean('THROTTLE_ENABLED', true)
	readonly bodyLimit = this.get('BODY_LIMIT', '100kb')

	// The Swagger page and openapi.json at /api/docs. On outside production, off in production: they map every
	// money and auth route. An explicit true in production is honoured, with a warning at startup.
	readonly swaggerEnabled = this.boolean('SWAGGER_ENABLED', !this.production)

	// Error reporting to Sentry. Off unless asked for.
	readonly sentry = {
		enabled: this.boolean('ENABLE_SENTRY', false),
		dsn: this.optional('SENTRY_DSN'),
	}

	constructor() {
		this.assertSafeForProduction()
	}

	// A production app without an API key, or open to every website, is almost always a mistake. Refuse to
	// start instead of running unprotected. Local development and tests are not affected.
	private assertSafeForProduction() {
		if (!this.production) return

		const problems: string[] = []

		if (!this.apiKey)
			problems.push('API_KEY is empty: set it, or replace ApiKeyGuard with real authentication')

		if (this.origin.some(origin => origin.trim() === '*'))
			problems.push('ORIGIN is "*": list the exact websites allowed to call the API')

		if (this.sentry.enabled && !this.sentry.dsn)
			problems.push('ENABLE_SENTRY is true but SENTRY_DSN is empty')

		if (problems.length) throw new Error(`Unsafe production settings:\n- ${problems.join('\n- ')}`)
	}

	private required(key: string): string {
		const value = process.env[key]

		if (!value) throw new Error(`Missing environment variable: ${key}`)

		return value
	}

	private get(key: string, fallback: string): string {
		return process.env[key] || fallback
	}

	private optional(key: string): string | undefined {
		return process.env[key] || undefined
	}

	private number(key: string, fallback: number): number {
		const value = process.env[key]

		return value ? Number.parseInt(value, 10) : fallback
	}

	private boolean(key: string, fallback: boolean): boolean {
		const value = process.env[key]?.trim().toLowerCase()

		if (!value) return fallback

		return value === 'true' || value === '1'
	}

	private logLevelFrom(value: string | undefined): LogLevel {
		const level = LOG_LEVELS.find(item => item === value)

		return level ?? (this.production ? 'info' : 'debug')
	}
}
