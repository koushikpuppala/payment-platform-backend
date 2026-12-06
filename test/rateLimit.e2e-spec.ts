import type { INestApplication } from '@nestjs/common'
import request from 'supertest'
import { DatabaseService } from '../src/database/database.service.js'
import { createApp } from './app.js'
import { useEnv } from './env.js'
import { resetDatabase } from './resetDatabase.js'

const KEY = 'e2e-service-key'

// Starts the app with rate limiting ON (the e2e default is off) and the service key set, as the Next server uses it.
const startApp = async (env: Record<string, string> = {}) => {
	const settings = useEnv()

	settings.set({ API_KEY: KEY, THROTTLE_ENABLED: 'true', ...env })

	const app: INestApplication = await createApp()

	await resetDatabase(app.get(DatabaseService))

	// Every call carries the service key. `ip` plays the browser address the Next server forwards.
	const post = (url: string, body: object, ip?: string) => {
		const call = request(app.getHttpServer()).post(url).set('x-api-key', KEY)

		return (ip ? call.set('x-forwarded-for', ip) : call).send(body)
	}

	return {
		app,
		post,
		stop: async () => {
			settings.restore()
			await app.close()
		},
	}
}

const login = (email: string) => ({ email, password: 'a wrong password' })
const nth = (index: number) => `198.51.100.${index}`

describe('Sign in rate limits (e2e)', () => {
	// covers: spec 0005 AC-13 (register: 5 per hour per client IP)
	it('allows 5 registrations an hour from one address and answers the 6th with 429 and Retry-After', async () => {
		const ctx = await startApp()

		try {
			for (let i = 0; i < 5; i++)
				await ctx
					.post(
						'/api/v1/auth/register',
						{ name: 'N', email: `u${i}@example.com`, password: 'correct horse battery' },
						nth(1),
					)
					.expect(201)

			const blocked = await ctx
				.post(
					'/api/v1/auth/register',
					{ name: 'N', email: 'u6@example.com', password: 'correct horse battery' },
					nth(1),
				)
				.expect(429)

			expect(blocked.body).toMatchObject({ error: true, code: 'RATE_LIMITED', statusCode: 429 })
			expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0)
			// Another address has its own budget.
			await ctx
				.post(
					'/api/v1/auth/register',
					{ name: 'N', email: 'u7@example.com', password: 'correct horse battery' },
					nth(2),
				)
				.expect(201)
		} finally {
			await ctx.stop()
		}
	})

	// covers: AC-13 (loginIp: 10 per 15 minutes per client IP)
	it('allows 10 sign ins in 15 minutes from one address and answers the 11th with 429', async () => {
		const ctx = await startApp()

		try {
			for (let i = 0; i < 10; i++)
				await ctx.post('/api/v1/auth/login', login(`user${i}@example.com`), nth(1)).expect(401)

			const blocked = await ctx
				.post('/api/v1/auth/login', login('user11@example.com'), nth(1))
				.expect(429)

			expect(blocked.body.code).toBe('RATE_LIMITED')
			expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0)
			await ctx.post('/api/v1/auth/login', login('user11@example.com'), nth(2)).expect(401)
		} finally {
			await ctx.stop()
		}
	})

	// covers: AC-13 (an IPv6 /64 is one bucket, an IPv4 mapped IPv6 address is its IPv4 address)
	it('counts every address of one IPv6 /64 in one sign in bucket, and another /64 in its own', async () => {
		const ctx = await startApp()

		try {
			// Ten different addresses of the same /64, each a new email so only the address limit can answer.
			for (let i = 0; i < 10; i++)
				await ctx
					.post('/api/v1/auth/login', login(`user${i}@example.com`), `2001:db8:1:2::${i + 1}`)
					.expect(401)

			const sameNetwork = await ctx
				.post(
					'/api/v1/auth/login',
					login('another@example.com'),
					'2001:db8:1:2:abcd:ef01:2345:6789',
				)
				.expect(429)

			expect(sameNetwork.body.code).toBe('RATE_LIMITED')
			await ctx
				.post('/api/v1/auth/login', login('another@example.com'), '2001:db8:1:3::1')
				.expect(401)
		} finally {
			await ctx.stop()
		}
	})

	it('counts an IPv4 mapped IPv6 address and the plain IPv4 address in one bucket', async () => {
		const ctx = await startApp()

		try {
			for (let i = 0; i < 5; i++)
				await ctx
					.post('/api/v1/auth/login', login(`plain${i}@example.com`), '198.51.100.40')
					.expect(401)
			for (let i = 0; i < 5; i++)
				await ctx
					.post('/api/v1/auth/login', login(`mapped${i}@example.com`), '::ffff:198.51.100.40')
					.expect(401)

			await ctx
				.post('/api/v1/auth/login', login('eleventh@example.com'), '198.51.100.40')
				.expect(429)
		} finally {
			await ctx.stop()
		}
	})

	// covers: AC-13 (loginEmail: 10 per 15 minutes per email, whatever the address)
	it('limits one email to 10 sign ins from any number of addresses, and spares other emails', async () => {
		const ctx = await startApp()

		try {
			for (let i = 0; i < 10; i++)
				await ctx.post('/api/v1/auth/login', login('target@example.com'), nth(10 + i)).expect(401)

			const blocked = await ctx
				.post('/api/v1/auth/login', login('target@example.com'), nth(99))
				.expect(429)

			expect(blocked.body.code).toBe('RATE_LIMITED')
			expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0)
			// The same address, another email: untouched.
			await ctx.post('/api/v1/auth/login', login('someone-else@example.com'), nth(99)).expect(401)
		} finally {
			await ctx.stop()
		}
	})

	it('counts an email the same way in any letter case and with spaces around it', async () => {
		const ctx = await startApp()

		try {
			for (let i = 0; i < 10; i++)
				await ctx
					.post(
						'/api/v1/auth/login',
						login(i % 2 ? ' TARGET@Example.com ' : 'target@example.com'),
						nth(10 + i),
					)
					.expect(401)

			await ctx.post('/api/v1/auth/login', login('Target@EXAMPLE.com'), nth(99)).expect(429)
		} finally {
			await ctx.stop()
		}
	})

	it('skips the email limit when the body has no email text, so validation answers and nothing is counted', async () => {
		const ctx = await startApp()

		try {
			for (let i = 0; i < 12; i++) {
				const answer = await ctx.post(
					'/api/v1/auth/login',
					{ email: 123, password: 'x' },
					nth(10 + i),
				)

				expect(answer.status).toBe(400)
			}
		} finally {
			await ctx.stop()
		}
	})

	// covers: AC-13, AC-14 (a forged forwarded address cannot dodge the limit without the service key)
	it('counts a caller without the service key by its socket address, whatever x-forwarded-for says', async () => {
		const ctx = await startApp({ THROTTLE_LIMIT: '3' })

		try {
			const keyless = (ip: string) =>
				request(ctx.app.getHttpServer()).get('/api/v1/auth/me').set('x-forwarded-for', ip)

			for (let i = 0; i < 3; i++) await keyless(nth(50 + i)).expect(401)

			// Four different forged addresses, one real one: the fourth call is limited, not refused for the key.
			await keyless(nth(60)).expect(429)
		} finally {
			await ctx.stop()
		}
	})

	it('believes x-forwarded-for from the Next server, so each customer has a budget of their own', async () => {
		const ctx = await startApp({ THROTTLE_LIMIT: '2' })

		try {
			const me = (ip: string) =>
				request(ctx.app.getHttpServer())
					.get('/api/v1/auth/me')
					.set('x-api-key', KEY)
					.set('x-forwarded-for', ip)

			await me(nth(1)).expect(401)
			await me(nth(1)).expect(401)
			await me(nth(1)).expect(429)
			await me(nth(2)).expect(401)
		} finally {
			await ctx.stop()
		}
	})

	// covers: AC-13 (refresh: 60 a minute; the write limit of 30 must not stop it)
	it('allows 60 refreshes a minute from one address even with the write limit at 30, and the 61st is 429', async () => {
		const ctx = await startApp({ THROTTLE_WRITE_LIMIT: '30', THROTTLE_LIMIT: '1000' })

		try {
			for (let i = 0; i < 60; i++)
				await ctx
					.post('/api/v1/auth/refresh', { refreshToken: 'unknown-token' }, nth(1))
					.expect(401)

			const blocked = await ctx
				.post('/api/v1/auth/refresh', { refreshToken: 'unknown-token' }, nth(1))
				.expect(429)

			expect(blocked.body.code).toBe('RATE_LIMITED')
		} finally {
			await ctx.stop()
		}
	})

	it('puts the default limit and nothing else on sign out', async () => {
		const ctx = await startApp({ THROTTLE_WRITE_LIMIT: '2', THROTTLE_LIMIT: '5' })

		try {
			// The write limit of 2 does not apply: five sign outs pass.
			for (let i = 0; i < 5; i++)
				await ctx.post('/api/v1/auth/logout', { refreshToken: 'unknown-token' }, nth(1)).expect(200)

			// The default limit of 5 does.
			await ctx.post('/api/v1/auth/logout', { refreshToken: 'unknown-token' }, nth(1)).expect(429)
		} finally {
			await ctx.stop()
		}
	})

	it('puts neither the default nor the write limit on the webhook routes (spec 0008 A-AC-3)', async () => {
		const ctx = await startApp({ THROTTLE_WRITE_LIMIT: '2', THROTTLE_LIMIT: '2' })

		try {
			// Unsigned calls are refused by the signature check (400), never by a limit (429).
			for (const provider of ['stripe', 'razorpay', 'cashfree'])
				for (let i = 0; i < 6; i++)
					expect(
						(await request(ctx.app.getHttpServer()).post(`/api/v1/webhooks/${provider}`).send({}))
							.status,
					).not.toBe(429)
		} finally {
			await ctx.stop()
		}
	})

	it('does not put the sign in limits on routes that do not name them', async () => {
		const ctx = await startApp({ THROTTLE_LIMIT: '1000' })

		try {
			for (let i = 0; i < 12; i++)
				await request(ctx.app.getHttpServer()).get('/api/health').expect(200)
		} finally {
			await ctx.stop()
		}
	})

	it('turns every sign in limit off with THROTTLE_ENABLED=false', async () => {
		const ctx = await startApp({ THROTTLE_ENABLED: 'false' })

		try {
			for (let i = 0; i < 12; i++)
				await ctx.post('/api/v1/auth/login', login('same@example.com'), nth(1)).expect(401)
		} finally {
			await ctx.stop()
		}
	})
})
