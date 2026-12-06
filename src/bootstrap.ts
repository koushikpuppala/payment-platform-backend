import { type INestApplication, VersioningType } from '@nestjs/common'
import type { NestExpressApplication } from '@nestjs/platform-express'
import helmet from 'helmet'
import { bodyParserErrorHandler } from './common/middlewares/bodyParserError.middleware.js'
import { RequestContextMiddleware } from './common/middlewares/requestContext.middleware.js'
import { createTrustedContextMiddleware } from './common/middlewares/trustedContext.middleware.js'
import { byPath, mountApiDocs } from './common/openapi/mountApiDocs.js'
import { createValidationPipe } from './common/pipes/validation.pipe.js'
import { Configuration } from './config/configuration.js'

/**
 * Everything a request passes through. Shared by main.ts and the e2e tests, so both run the same app.
 * Logging and listening stay in main.ts.
 */
export const configureApp = (app: INestApplication): INestApplication => {
	const config = app.get(Configuration)
	const express = app.getHttpAdapter().getInstance()

	// Left off on purpose (TRUST_PROXY stays unset): Express would believe `x-forwarded-for` from any caller.
	// The client address comes from `createTrustedContextMiddleware`, which believes it only with the service key.
	express.set('trust proxy', config.trustProxy)

	// Parse the query string with Node's plain parser. The default one (qs) turns `?a[b][c]=1` into nested
	// objects, which is a way to send expensive or surprising input. Our DTOs only take flat values.
	express.set('query parser', 'simple')

	app.use(createTrustedContextMiddleware(config))
	app.use(new RequestContextMiddleware().use)

	// Limit the size of a JSON body, and answer too large or broken bodies with the standard JSON error.
	;(app as NestExpressApplication).useBodyParser('json', { limit: config.bodyLimit })
	app.use(bodyParserErrorHandler)

	// The shared helmet settings. Only the Content Security Policy differs between the API and its docs page.
	const policy = (directives: Record<string, string[]>) =>
		helmet({
			contentSecurityPolicy: { useDefaults: false, directives },
			// Browsers may call this API from the websites in ORIGIN, so other origins may read its responses.
			crossOriginResourcePolicy: { policy: 'cross-origin' },
			referrerPolicy: { policy: 'no-referrer' },
			// HSTS tells browsers to use HTTPS only. Turned on in production, where HTTPS is expected.
			hsts: config.production ? { maxAge: 31_536_000, includeSubDomains: true } : false,
		})

	// This API only returns JSON, so every response gets a policy that allows nothing else to load. The Swagger
	// page at /api/docs is the one exception: it needs its own scripts, styles and images.
	app.use(
		byPath(
			policy({
				defaultSrc: ["'self'"],
				styleSrc: ["'self'", "'unsafe-inline'"],
				imgSrc: ["'self'", 'data:'],
				frameAncestors: ["'none'"],
			}),
			policy({
				defaultSrc: ["'none'"],
				frameAncestors: ["'none'"],
				baseUri: ["'none'"],
				formAction: ["'none'"],
			}),
		),
	)

	app.enableCors({
		origin: config.origin,
		methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
		allowedHeaders: ['content-type', 'x-api-key'],
		exposedHeaders: ['x-request-id', 'retry-after'],
		maxAge: 600,
	})
	app.enableShutdownHooks()

	// Routes become /api/v1/... Routes marked VERSION_NEUTRAL (health) stay at /api/...
	app.setGlobalPrefix('api')
	app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' })

	// Check every request body and query against its DTO class. Unknown fields are rejected.
	app.useGlobalPipes(createValidationPipe())

	// The Swagger page and openapi.json. Off in production unless SWAGGER_ENABLED says otherwise.
	if (config.swaggerEnabled) mountApiDocs(app)

	return app
}
