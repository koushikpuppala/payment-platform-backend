import { Configuration } from './configuration.js'

describe('Configuration', () => {
	const original = { ...process.env }

	afterEach(() => {
		process.env = { ...original }
	})

	it('reads settings and applies defaults', () => {
		process.env.DATABASE_URL = 'postgresql://x'
		process.env.PORT = ''
		process.env.ORIGIN = 'http://a.test,http://b.test'

		const config = new Configuration()

		expect(config.port).toBe(8080)
		expect(config.origin).toEqual(['http://a.test', 'http://b.test'])
		expect(config.databaseUrl).toBe('postgresql://x')
	})

	it('fails fast when DATABASE_URL is missing', () => {
		delete process.env.DATABASE_URL

		expect(() => new Configuration()).toThrow('DATABASE_URL')
	})

	it('falls back to a default log level for unknown values', () => {
		process.env.DATABASE_URL = 'postgresql://x'
		process.env.LOG_LEVEL = 'loud'
		process.env.NODE_ENV = 'test'

		expect(new Configuration().logLevel).toBe('debug')
	})

	describe('defaults for logging, audit log and security', () => {
		beforeEach(() => {
			process.env.DATABASE_URL = 'postgresql://x'
			process.env.NODE_ENV = 'development'
			for (const key of [
				'LOG_DIR',
				'LOG_TO_FILE',
				'AUDIT_LOG_ENABLED',
				'THROTTLE_ENABLED',
				'BODY_LIMIT',
				'ENABLE_SENTRY',
				'SENTRY_DSN',
			])
				delete process.env[key]
		})

		it('has everything on except Sentry', () => {
			const config = new Configuration()

			expect(config).toMatchObject({
				logDir: 'logs',
				logToFile: true,
				auditLogEnabled: true,
				throttleEnabled: true,
				bodyLimit: '100kb',
				sentry: { enabled: false, dsn: undefined },
			})
		})

		it.each([
			['false', false],
			['0', false],
			['FALSE', false],
			['true', true],
			['1', true],
		])('reads the switch value %j as %s', (value, expected) => {
			process.env.AUDIT_LOG_ENABLED = value
			process.env.LOG_TO_FILE = value
			process.env.THROTTLE_ENABLED = value

			expect(new Configuration()).toMatchObject({
				auditLogEnabled: expected,
				logToFile: expected,
				throttleEnabled: expected,
			})
		})
	})

	describe('production safety checks', () => {
		beforeEach(() => {
			process.env.DATABASE_URL = 'postgresql://x'
			process.env.NODE_ENV = 'production'
			process.env.API_KEY = 'a-real-key'
			process.env.ORIGIN = 'https://app.example.com'
			delete process.env.ENABLE_SENTRY
			delete process.env.SENTRY_DSN
		})

		it('starts with an API key and a listed origin', () => {
			expect(() => new Configuration()).not.toThrow()
		})

		it('refuses to start without an API key', () => {
			process.env.API_KEY = ''

			expect(() => new Configuration()).toThrow(/API_KEY is empty/)
		})

		it('refuses a wildcard origin', () => {
			process.env.ORIGIN = 'https://app.example.com, *'

			expect(() => new Configuration()).toThrow(/ORIGIN is "\*"/)
		})

		it('refuses Sentry switched on without a DSN', () => {
			process.env.ENABLE_SENTRY = 'true'

			expect(() => new Configuration()).toThrow(/SENTRY_DSN is empty/)
		})

		it('lists every problem at once', () => {
			process.env.API_KEY = ''
			process.env.ORIGIN = '*'

			expect(() => new Configuration()).toThrow(/API_KEY[\s\S]*ORIGIN/)
		})

		it('is not enforced outside production, so local development stays easy', () => {
			process.env.NODE_ENV = 'development'
			process.env.API_KEY = ''
			process.env.ORIGIN = '*'

			expect(() => new Configuration()).not.toThrow()
		})
	})
})
