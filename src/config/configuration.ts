import { Injectable } from '@nestjs/common'
import { parseTrustProxy } from '../common/utils/trustProxy.js'
import type { LogLevel } from '../types/logger.js'

const LOG_LEVELS: LogLevel[] = ['debug', 'info', 'warn', 'error']

/** The shortest access token secret production accepts (HS256 wants a key as long as its 256 bit hash). */
const MIN_SECRET_BYTES = 32
const SAMPLE_JWT_ACCESS_SECRET = 'dev-only-access-secret-change-me-0123456789abcdef'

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

	// Sign in (spec 0005). The access token is signed with the secret. Times are whole seconds or days.
	readonly jwtAccessSecret = this.required('JWT_ACCESS_SECRET')
	readonly accessTokenTtlSeconds = this.positiveInteger('ACCESS_TOKEN_TTL_SECONDS', 900)
	readonly sessionIdleDays = this.positiveInteger('SESSION_IDLE_DAYS', 7)
	readonly sessionMaxDays = this.positiveInteger('SESSION_MAX_DAYS', 30)
	readonly refreshReuseGraceSeconds = this.positiveInteger('REFRESH_REUSE_GRACE_SECONDS', 10)

	// Seed script only (spec 0006 child 0001). Demo data is for local and test databases and is refused in
	// production. The admin bootstrap works everywhere: it gives a real database its first admin.
	readonly seedDemoData = this.boolean('SEED_DEMO_DATA', false)
	readonly seedDemoPassword = this.optional('SEED_DEMO_PASSWORD')
	readonly seedAdminEmail = this.optional('SEED_ADMIN_EMAIL')
	readonly seedAdminPassword = this.optional('SEED_ADMIN_PASSWORD')

	// Payments (spec 0006 child 0002). APP_BASE_URL builds the addresses Stripe sends the customer back to.
	// GATEWAY_TIMEOUT_MS bounds every provider call. The Stripe keys never leave the server.
	readonly appBaseUrl = this.get('APP_BASE_URL', 'http://localhost:3000').replace(/\/+$/, '')
	readonly gatewayTimeoutMs = this.positiveInteger('GATEWAY_TIMEOUT_MS', 10000)
	readonly stripeSecretKey = this.optional('STRIPE_SECRET_KEY')
	readonly stripeWebhookSecret = this.optional('STRIPE_WEBHOOK_SECRET')

	// Razorpay (spec 0007 child 0004). No keys, no adapter: the gateway stays unavailable.
	readonly razorpayKeyId = this.optional('RAZORPAY_KEY_ID')
	readonly razorpayKeySecret = this.optional('RAZORPAY_KEY_SECRET')
	readonly razorpayWebhookSecret = this.optional('RAZORPAY_WEBHOOK_SECRET')

	// Cashfree (spec 0008 part A). No keys, no adapter.
	readonly cashfreeClientId = this.optional('CASHFREE_CLIENT_ID')
	readonly cashfreeClientSecret = this.optional('CASHFREE_CLIENT_SECRET')
	readonly cashfreeEnv: 'sandbox' | 'production' =
		this.get('CASHFREE_ENV', 'sandbox') === 'production' ? 'production' : 'sandbox'

	// Background work (spec 0008 part C). The worker polls the outbox table. Off by default under test, where a
	// test drives it with `runOnce()`.
	readonly outboxWorkerEnabled = this.boolean(
		'OUTBOX_WORKER_ENABLED',
		process.env.NODE_ENV !== 'test',
	)
	readonly outboxPollSeconds = this.positiveInteger('OUTBOX_POLL_SECONDS', 5)
	readonly outboxBatch = this.positiveInteger('OUTBOX_BATCH', 10)
	readonly outboxMaxAttempts = this.positiveInteger('OUTBOX_MAX_ATTEMPTS', 8)
	readonly reconcileIntervalMinutes = this.positiveInteger('RECONCILE_INTERVAL_MINUTES', 5)
	readonly reconcileStaleMinutes = this.positiveInteger('RECONCILE_STALE_MINUTES', 35)

	// Mail (spec 0007 child 0002). Mailpit takes SMTP on 1025 locally. The links in a mail are built from APP_BASE_URL.
	readonly smtpHost = this.get('SMTP_HOST', 'localhost')
	readonly smtpPort = this.positiveInteger('SMTP_PORT', 1025)
	readonly smtpSecure = this.boolean('SMTP_SECURE', false)
	readonly smtpUser = this.optional('SMTP_USER')
	readonly smtpPassword = this.optional('SMTP_PASSWORD')
	readonly mailFrom = this.get('MAIL_FROM', 'Payments <no-reply@payments.local>')

	// Account recovery (spec 0007 child 0002): how long a mailed link lives, and when repeated bad sign ins lock an account.
	readonly verifyTokenTtlHours = this.positiveInteger('VERIFY_TOKEN_TTL_HOURS', 24)
	readonly resetTokenTtlMinutes = this.positiveInteger('RESET_TOKEN_TTL_MINUTES', 30)
	readonly loginLockThreshold = this.positiveInteger('LOGIN_LOCK_THRESHOLD', 5)
	readonly loginLockMinutes = this.positiveInteger('LOGIN_LOCK_MINUTES', 15)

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

		if (Buffer.byteLength(this.jwtAccessSecret) < MIN_SECRET_BYTES)
			problems.push(
				`JWT_ACCESS_SECRET is shorter than ${MIN_SECRET_BYTES} bytes: use 32 random bytes`,
			)

		if (this.jwtAccessSecret === SAMPLE_JWT_ACCESS_SECRET)
			problems.push('JWT_ACCESS_SECRET is the sample value from .env.example: use 32 random bytes')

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

	// A setting that must be a whole number above zero. Fails at startup instead of signing tokens that never expire.
	private positiveInteger(key: string, fallback: number): number {
		const value = process.env[key]

		if (!value) return fallback

		const parsed = Number(value)

		if (!Number.isInteger(parsed) || parsed <= 0)
			throw new Error(`${key} must be a whole number above zero`)

		return parsed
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
