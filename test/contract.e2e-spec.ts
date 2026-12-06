import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { INestApplication } from '@nestjs/common'
import { ERROR_CODES } from '../src/common/errors/errorCodes.js'
import { buildOpenApiDocument } from '../src/common/openapi/buildOpenApiDocument.js'
import { serializeOpenApiDocument } from '../src/common/openapi/sortKeys.js'
import type { OperationObject } from '../src/types/openapi.js'
import { createApp } from './app.js'
import { useEnv } from './env.js'
import { createSession, withBearer } from './helpers/signIn.js'

const committed = readFileSync(resolve(import.meta.dirname, '..', 'openapi.json'), 'utf8')

const startApp = async (env: Record<string, string | undefined> = {}) => {
	const settings = useEnv()

	settings.set(env)

	const app: INestApplication = await createApp()
	const { accessToken } = await createSession(app)

	return {
		app,
		http: () => withBearer(app, accessToken),
		stop: async () => {
			settings.restore()
			await app.close()
		},
	}
}

// The operations of the real API. The test only ProbeModule is mounted in createApp(), so its routes are
// left out: they are not part of the contract.
const apiOperations = (document: ReturnType<typeof buildOpenApiDocument>) =>
	Object.entries(document.paths)
		.filter(([path]) => !path.includes('/probe'))
		.flatMap(([path, item]) =>
			Object.entries(item).map(([method, operation]) => ({
				path,
				method,
				operation: operation as OperationObject,
			})),
		)

describe('API contract (e2e)', () => {
	let ctx: Awaited<ReturnType<typeof startApp>>

	beforeAll(async () => {
		ctx = await startApp({ SWAGGER_ENABLED: 'true' })
	})

	afterAll(() => ctx.stop())

	describe('the document', () => {
		it('is exactly the committed openapi.json, byte for byte, for the app that ships', async () => {
			// No probe routes: they exist only in tests and are not part of the contract.
			const shipped = await createApp({ probe: false })

			try {
				expect(serializeOpenApiDocument(buildOpenApiDocument(shipped))).toBe(committed)
			} finally {
				await shipped.close()
			}
		})

		it('serves that document at /api/docs/openapi.json', async () => {
			const { body } = await ctx.http().get('/api/docs/openapi.json').expect(200)

			expect(body.info).toEqual(JSON.parse(committed).info)
			expect(body.components.securitySchemes).toEqual(
				JSON.parse(committed).components.securitySchemes,
			)
		})

		it('is byte stable when serialised twice', () => {
			const one = serializeOpenApiDocument(buildOpenApiDocument(ctx.app))
			const two = serializeOpenApiDocument(buildOpenApiDocument(ctx.app))

			expect(one).toBe(two)
			expect(one.endsWith('}\n')).toBe(true)
		})

		it('has the shared schemas, the security schemes, and no server or timestamp', () => {
			const document = JSON.parse(committed)

			expect(Object.keys(document.components.schemas)).toEqual(
				expect.arrayContaining([
					'AuditLogPageEnvelope',
					'PaginationMeta',
					'ErrorResponse',
					'FieldError',
					'Money',
					'ErrorCode',
				]),
			)
			expect(document.components.securitySchemes).toMatchObject({
				'x-api-key': { type: 'apiKey', in: 'header', name: 'x-api-key' },
				bearer: { type: 'http', scheme: 'bearer' },
			})
			expect(document.info.version).toBe('1')
			expect(document.servers).toBeUndefined()
			expect(document.components.schemas.ErrorCode.enum).toEqual(Object.keys(ERROR_CODES))
		})

		it('describes money as an int64 integer plus a currency, with no float', () => {
			const { Money } = JSON.parse(committed).components.schemas

			expect(Money.properties.amount).toMatchObject({ type: 'integer', format: 'int64' })
			expect(Money.properties.currency.enum ?? Money.properties.currency.allOf).toBeDefined()
			expect(committed).not.toMatch(/"type": "number"/)
		})

		// covers: spec 0005 AC-12
		it('names the service key and the bearer on every protected operation, the key alone on anonymous ones, and nothing on public ones', () => {
			const document = buildOpenApiDocument(ctx.app)
			const anonymous = new Set([
				'/api/v1/auth/register',
				'/api/v1/auth/login',
				'/api/v1/auth/refresh',
				'/api/v1/auth/logout',
				'/api/v1/auth/verify-email',
				'/api/v1/auth/forgot-password',
				'/api/v1/auth/reset-password',
			])
			const seen = { protectedOps: 0, anonymousOps: 0, publicOps: 0 }

			// The document level requirement is the service key alone: it is what an anonymous route keeps.
			expect(document.security).toEqual([{ 'x-api-key': [] }])

			for (const { path, operation } of apiOperations(document)) {
				if (Array.isArray(operation.security) && operation.security.length === 0) {
					seen.publicOps++
				} else if (anonymous.has(path)) {
					expect(operation.security, path).toBeUndefined()
					seen.anonymousOps++
				} else {
					expect(operation.security, path).toEqual([{ 'x-api-key': [], bearer: [] }])
					seen.protectedOps++
				}
			}

			expect(seen.protectedOps).toBeGreaterThan(0)
			expect(seen.publicOps).toBeGreaterThan(0)
			expect(seen.anonymousOps).toBeGreaterThan(0)
		})

		it('lists the standard errors on every operation, minus what cannot happen on it', () => {
			for (const { path, operation } of apiOperations(buildOpenApiDocument(ctx.app))) {
				const codes = Object.keys(operation.responses)
				const isPublic = Array.isArray(operation.security) && operation.security.length === 0
				const unthrottled = 'x-unthrottled' in operation
				const takesInput = Boolean(operation.parameters?.length) || Boolean(operation.requestBody)
				const expected = [
					'500',
					...(isPublic ? [] : ['401', '403']),
					...(unthrottled ? [] : ['429']),
					...(takesInput ? ['400'] : []),
				]

				expect(codes, path).toEqual(expect.arrayContaining(expected))
			}
		})

		it('lists page, limit and sort on every operation marked x-paginated', () => {
			const paginated = apiOperations(buildOpenApiDocument(ctx.app)).filter(
				({ operation }) => operation['x-paginated'] === true,
			)

			expect(paginated.length).toBeGreaterThan(0)

			for (const { path, operation } of paginated) {
				const names = (operation.parameters as { name: string }[]).map(param => param.name)

				expect(names, path).toEqual(expect.arrayContaining(['page', 'limit', 'sort']))
			}
		})
	})

	describe('the Swagger page', () => {
		it('serves the page and the document without the API key, with the relaxed policy only there', async () => {
			const keyed = await startApp({ SWAGGER_ENABLED: 'true', API_KEY: 'secret-key' })

			try {
				const page = await keyed.http().get('/api/docs').redirects(1).expect(200)
				const json = await keyed.http().get('/api/docs/openapi.json').expect(200)
				const other = await keyed.http().get('/api/health').expect(200)

				expect(page.headers['content-security-policy']).toContain("default-src 'self'")
				expect(json.headers['content-security-policy']).toContain("default-src 'self'")
				expect(other.headers['content-security-policy']).toContain("default-src 'none'")
				await keyed.http().get('/api/v1/audit-logs').expect(401)
			} finally {
				await keyed.stop()
			}
		})

		it('answers 404 for both routes when SWAGGER_ENABLED is false, and keeps the strict policy', async () => {
			const off = await startApp({ SWAGGER_ENABLED: 'false' })

			try {
				await off.http().get('/api/docs').expect(404)
				await off.http().get('/api/docs/openapi.json').expect(404)

				const health = await off.http().get('/api/health').expect(200)

				expect(health.headers['content-security-policy']).toContain("default-src 'none'")
			} finally {
				await off.stop()
			}
		})

		it('defaults to off in production', async () => {
			const prod = await startApp({
				NODE_ENV: 'production',
				SWAGGER_ENABLED: undefined,
				API_KEY: 'secret-key',
				ORIGIN: 'http://localhost:3000',
			})

			try {
				await prod.http().get('/api/docs/openapi.json').expect(404)
			} finally {
				await prod.stop()
			}
		})
	})

	describe('the error body', () => {
		it('answers a failed query with VALIDATION_FAILED and one entry per field', async () => {
			const { body } = await ctx
				.http()
				.get('/api/v1/audit-logs?limit=500&action=EXPLODE')
				.expect(400)

			expect(body).toMatchObject({ error: true, code: 'VALIDATION_FAILED', statusCode: 400 })
			// One entry per failed field. Their order is class-validator's, so only the set is checked here.
			expect(body.errors).toHaveLength(2)
			expect(body.errors).toEqual(
				expect.arrayContaining([
					{ field: 'limit', message: 'limit must not be greater than 100' },
					{ field: 'action', message: expect.stringContaining('action must be one of') },
				]),
			)
			expect(body.message).toBe(body.errors[0].message)
		})

		it('answers a missing route with NOT_FOUND', async () => {
			const { body } = await ctx.http().get('/api/v1/nothing-here').expect(404)

			expect(body).toMatchObject({ error: true, code: 'NOT_FOUND', statusCode: 404 })
		})

		it('answers a body that is not JSON with BAD_REQUEST, a huge one with PAYLOAD_TOO_LARGE', async () => {
			const broken = await ctx
				.http()
				.post('/api/v1/probe')
				.set('content-type', 'application/json')
				.send('{ not json')
				.expect(400)
			const huge = await ctx
				.http()
				.post('/api/v1/probe')
				.set('content-type', 'application/json')
				.send(JSON.stringify({ title: 'x'.repeat(200_000) }))
				.expect(413)

			expect(broken.body).toMatchObject({ code: 'BAD_REQUEST', statusCode: 400 })
			expect(huge.body).toMatchObject({ code: 'PAYLOAD_TOO_LARGE', statusCode: 413 })
		})

		it('answers an unsupported content encoding with UNSUPPORTED_MEDIA_TYPE', async () => {
			const { body } = await ctx
				.http()
				.post('/api/v1/probe')
				.set('content-type', 'application/json')
				.set('content-encoding', 'compress')
				.send('{"title":"x"}')
				.expect(415)

			expect(body).toMatchObject({ code: 'UNSUPPORTED_MEDIA_TYPE', statusCode: 415 })
		})

		it('hides the real message of a crash behind INTERNAL_ERROR', async () => {
			const { body } = await ctx.http().get('/api/v1/probe/crash').expect(500)

			expect(body).toMatchObject({
				code: 'INTERNAL_ERROR',
				message: 'Internal Server Error',
				statusCode: 500,
			})
			expect(JSON.stringify(body)).not.toContain('secret_table')
		})

		it('answers a throttled request with RATE_LIMITED and a plain Retry-After', async () => {
			const limited = await startApp({
				THROTTLE_ENABLED: 'true',
				THROTTLE_LIMIT: '2',
				THROTTLE_WRITE_LIMIT: '100',
			})

			try {
				await limited.http().get('/api/v1/probe').expect(200)
				await limited.http().get('/api/v1/probe').expect(200)

				const blocked = await limited.http().get('/api/v1/probe').expect(429)

				expect(blocked.body).toMatchObject({ code: 'RATE_LIMITED', statusCode: 429, error: true })
				expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0)
				expect(blocked.headers['retry-after-write']).toBeUndefined()
			} finally {
				await limited.stop()
			}
		})
	})

	describe('lists', () => {
		it('answers a page past the end with 200, no rows, and the real total', async () => {
			const { body } = await ctx.http().get('/api/v1/audit-logs?page=999&limit=10').expect(200)

			expect(body.result).toEqual([])
			expect(body.pagination).toMatchObject({ page: 999, limit: 10 })
			expect(body.pagination.totalPages).toBeGreaterThanOrEqual(1)
			expect(body.count).toBe(body.pagination.total)
		})

		it('refuses from at or after to on the field `to`', async () => {
			const { body } = await ctx
				.http()
				.get('/api/v1/audit-logs?from=2026-12-02T00:00:00Z&to=2026-12-01T00:00:00Z')
				.expect(400)

			expect(body.errors).toEqual([{ field: 'to', message: 'to must be later than from' }])
		})

		it('refuses a sort that is not on the allowlist, and accepts one that is', async () => {
			const bad = await ctx.http().get('/api/v1/audit-logs?sort=password').expect(400)

			expect(bad.body.errors[0].field).toBe('sort')
			await ctx.http().get('/api/v1/audit-logs?sort=-entity').expect(200)
		})

		it('takes a `+` offset when it is sent as %2B', async () => {
			await ctx.http().get('/api/v1/audit-logs?from=2026-12-01T05:30:00%2B05:30').expect(200)
		})
	})

	describe('idempotency', () => {
		it('refuses a missing or malformed key before the body is checked', async () => {
			const missing = await ctx.http().post('/api/v1/probe/idempotent').send({}).expect(400)
			const bad = await ctx
				.http()
				.post('/api/v1/probe/idempotent')
				.set('Idempotency-Key', 'short')
				.send({})
				.expect(400)

			expect(missing.body).toMatchObject({ code: 'IDEMPOTENCY_KEY_REQUIRED' })
			expect(bad.body).toMatchObject({ code: 'IDEMPOTENCY_KEY_INVALID' })
		})

		it('hands the checked key to the handler', async () => {
			const { body } = await ctx
				.http()
				.post('/api/v1/probe/idempotent')
				.set('Idempotency-Key', 'order-0001-try-1')
				.send({ title: 'x' })
				.expect(201)

			expect(body.result).toEqual({ key: 'order-0001-try-1', title: 'x' })
		})

		it('documents the key header and the replay header on the operation', () => {
			const operation = buildOpenApiDocument(ctx.app).paths['/api/v1/probe/idempotent']?.post as
				| OperationObject
				| undefined

			expect(operation?.['x-idempotent']).toBe(true)
			expect(JSON.stringify(operation?.parameters)).toContain('Idempotency-Key')
			expect(JSON.stringify(operation?.responses['201'])).toContain('Idempotent-Replayed')
			expect(Object.keys(operation?.responses ?? {})).toEqual(
				expect.arrayContaining(['409', '422']),
			)
		})
	})
})
