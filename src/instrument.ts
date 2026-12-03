// Error reporting with Sentry. Imported first in main.ts, before anything else is loaded.
// It does nothing unless ENABLE_SENTRY=true (and SENTRY_DSN is set), so it is off by default.
import './loadEnv.js'
import { init } from '@sentry/nestjs'
import { redact } from './common/utils/redact.js'
import { Configuration } from './config/configuration.js'

const { sentry, production } = new Configuration()

if (sentry.enabled) {
	init({
		dsn: sentry.dsn,
		environment: production ? 'production' : 'development',
		// Scrub anything that looks like a secret (tokens, cookies, API keys, passwords) from an event before
		// it leaves the app. Do not add the user's IP address, cookies or headers to events yourself.
		beforeSend: event => redact(event) as typeof event,
	})
}
