import type { INestApplication } from '@nestjs/common'
import request from 'supertest'
import { createApp } from './app.js'

describe('Health (e2e)', () => {
	let app: INestApplication

	beforeAll(async () => {
		app = await createApp()
	})

	afterAll(() => app.close())

	it('GET /api/health is alive', async () => {
		const { body } = await request(app.getHttpServer()).get('/api/health').expect(200)

		expect(body).toMatchObject({ message: 'Service is alive.', result: { status: 'ok' } })
	})

	it('GET /api/health/ready checks PostgreSQL and Redis', async () => {
		const { body } = await request(app.getHttpServer()).get('/api/health/ready').expect(200)

		expect(body.result).toEqual({ status: 'ok', checks: { database: true, redis: true } })
	})

	it('sends an X-Request-Id header', async () => {
		const response = await request(app.getHttpServer()).get('/api/health')

		expect(response.headers['x-request-id']).toBeTruthy()
	})
})
