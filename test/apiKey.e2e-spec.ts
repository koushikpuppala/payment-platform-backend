import type { INestApplication } from '@nestjs/common'
import request from 'supertest'
import { createApp } from './app.js'
import { useEnv } from './env.js'
import { createSession, withBearer } from './helpers/signIn.js'

describe('API key (e2e)', () => {
	const env = useEnv()
	let app: INestApplication

	beforeAll(async () => {
		env.set({ API_KEY: 'test-key' })
		app = await createApp()
	})

	afterAll(async () => {
		env.restore()
		await app.close()
	})

	it('rejects a protected route without the key', async () => {
		await request(app.getHttpServer()).get('/api/v1/probe').expect(401)
	})

	it('accepts the key together with a signed in user', async () => {
		const { accessToken } = await createSession(app)

		await withBearer(app, accessToken).get('/api/v1/probe').set('x-api-key', 'test-key').expect(200)
	})

	it('still needs the key when the user is signed in', async () => {
		const { accessToken } = await createSession(app)

		await withBearer(app, accessToken).get('/api/v1/probe').expect(401)
	})

	it('keeps health open', async () => {
		await request(app.getHttpServer()).get('/api/health').expect(200)
	})
})
