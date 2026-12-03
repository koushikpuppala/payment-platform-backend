import type { INestApplication } from '@nestjs/common'
import request from 'supertest'
import { createApp } from './app.js'
import { useEnv } from './env.js'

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
		await request(app.getHttpServer()).get('/api/v1/notes').expect(401)
	})

	it('accepts the key', async () => {
		await request(app.getHttpServer()).get('/api/v1/notes').set('x-api-key', 'test-key').expect(200)
	})

	it('keeps health open', async () => {
		await request(app.getHttpServer()).get('/api/health').expect(200)
	})
})
