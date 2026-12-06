import type { INestApplication } from '@nestjs/common'
import { createApp } from './app.js'
import { useEnv } from './env.js'
import { createSession, withBearer } from './helpers/signIn.js'

const startApp = async (env: Record<string, string | undefined>) => {
	const settings = useEnv()

	settings.set(env)

	const app: INestApplication = await createApp()
	// Signed in over the services, not HTTP, so setting up never uses the rate limit these tests count.
	const { accessToken } = await createSession(app)

	return {
		http: () => withBearer(app, accessToken),
		stop: async () => {
			settings.restore()
			await app.close()
		},
	}
}

describe('Rate limiting (e2e)', () => {
	it('answers 429 in the standard shape once the limit is used up, and tells the client when to retry', async () => {
		const ctx = await startApp({
			THROTTLE_ENABLED: 'true',
			THROTTLE_LIMIT: '3',
			THROTTLE_WRITE_LIMIT: '100',
		})

		try {
			for (let i = 0; i < 3; i++) await ctx.http().get('/api/v1/probe').expect(200)

			const blocked = await ctx.http().get('/api/v1/probe').expect(429)

			expect(blocked.body).toMatchObject({ error: true, statusCode: 429 })
			expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0)
		} finally {
			await ctx.stop()
		}
	})

	it('has a stricter limit for requests that change data, and leaves reads alone', async () => {
		const ctx = await startApp({
			THROTTLE_ENABLED: 'true',
			THROTTLE_LIMIT: '100',
			THROTTLE_WRITE_LIMIT: '2',
		})

		try {
			await ctx.http().post('/api/v1/probe').send({ title: 'one' }).expect(201)
			await ctx.http().post('/api/v1/probe').send({ title: 'two' }).expect(201)
			await ctx.http().post('/api/v1/probe').send({ title: 'three' }).expect(429)
			await ctx.http().get('/api/v1/probe').expect(200)
		} finally {
			await ctx.stop()
		}
	})

	it('never limits the health routes', async () => {
		const ctx = await startApp({ THROTTLE_ENABLED: 'true', THROTTLE_LIMIT: '1' })

		try {
			for (let i = 0; i < 5; i++) await ctx.http().get('/api/health').expect(200)
		} finally {
			await ctx.stop()
		}
	})

	it('slows down guessing the API key', async () => {
		const ctx = await startApp({
			THROTTLE_ENABLED: 'true',
			THROTTLE_LIMIT: '3',
			THROTTLE_WRITE_LIMIT: '100',
			API_KEY: 'right-key',
		})

		try {
			for (let i = 0; i < 3; i++)
				await ctx.http().get('/api/v1/probe').set('x-api-key', `guess-${i}`).expect(401)

			await ctx.http().get('/api/v1/probe').set('x-api-key', 'guess-3').expect(429)
		} finally {
			await ctx.stop()
		}
	})

	it('can be switched off with THROTTLE_ENABLED=false', async () => {
		const ctx = await startApp({ THROTTLE_ENABLED: 'false', THROTTLE_LIMIT: '1' })

		try {
			for (let i = 0; i < 4; i++) await ctx.http().get('/api/v1/probe').expect(200)
		} finally {
			await ctx.stop()
		}
	})

	it('also switches off the stricter limit for writes', async () => {
		const ctx = await startApp({
			THROTTLE_ENABLED: 'false',
			THROTTLE_LIMIT: '100',
			THROTTLE_WRITE_LIMIT: '1',
		})

		try {
			for (let i = 0; i < 4; i++)
				await ctx
					.http()
					.post('/api/v1/probe')
					.send({ title: `n${i}` })
					.expect(201)
		} finally {
			await ctx.stop()
		}
	})
})

describe('Headers, limits and CORS (e2e)', () => {
	let ctx: Awaited<ReturnType<typeof startApp>>

	beforeAll(async () => {
		ctx = await startApp({ ORIGIN: 'http://allowed.test' })
	})

	afterAll(() => ctx.stop())

	it('sends strict security headers and hides the framework', async () => {
		const { headers } = await ctx.http().get('/api/health').expect(200)

		expect(headers['content-security-policy']).toContain("default-src 'none'")
		expect(headers['x-content-type-options']).toBe('nosniff')
		expect(headers['referrer-policy']).toBe('no-referrer')
		expect(headers['x-powered-by']).toBeUndefined()
		// HSTS is only for production, where HTTPS is expected.
		expect(headers['strict-transport-security']).toBeUndefined()
	})

	it('refuses a body over the size limit with a JSON 413', async () => {
		const { body } = await ctx
			.http()
			.post('/api/v1/probe')
			.send({ title: 'big', content: 'x'.repeat(150_000) })
			.expect(413)

		expect(body).toMatchObject({ error: true, statusCode: 413 })
	})

	it('answers broken JSON with a JSON 400, not an HTML page', async () => {
		const { body, headers } = await ctx
			.http()
			.post('/api/v1/probe')
			.set('content-type', 'application/json')
			.send('{"title": ')
			.expect(400)

		expect(headers['content-type']).toContain('application/json')
		expect(body).toMatchObject({ error: true, statusCode: 400 })
	})

	it('does not turn nested query strings into objects', async () => {
		await ctx.http().get('/api/v1/probe?page[a]=1').expect(400)
	})

	it('lets only the listed origin call the API from a browser', async () => {
		const allowed = await ctx
			.http()
			.options('/api/v1/probe')
			.set('origin', 'http://allowed.test')
			.set('access-control-request-method', 'GET')
		const other = await ctx
			.http()
			.options('/api/v1/probe')
			.set('origin', 'http://evil.test')
			.set('access-control-request-method', 'GET')

		expect(allowed.headers['access-control-allow-origin']).toBe('http://allowed.test')
		expect(other.headers['access-control-allow-origin']).toBeUndefined()
	})
})
