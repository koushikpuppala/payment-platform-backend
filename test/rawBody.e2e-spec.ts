import type { INestApplication } from '@nestjs/common'
import request from 'supertest'
import { createApp } from './app.js'

describe('Raw request body (e2e)', () => {
	let app: INestApplication

	beforeAll(async () => {
		app = await createApp()
	})

	afterAll(() => app.close())

	it('gives a webhook route the exact bytes that were posted, not a re-serialised copy', async () => {
		// Odd spacing, an escaped slash and non ASCII text: all lost if the body were parsed and written back.
		const sent = '{ "b":1,\n  "a" : "café \\/ ₹",  "unknown_field": true }'

		const { body } = await request(app.getHttpServer())
			.post('/api/v1/probe/raw')
			.set('content-type', 'application/json')
			.send(sent)
			.expect(201)

		expect(Buffer.from(body.result.base64, 'base64').equals(Buffer.from(sent, 'utf8'))).toBe(true)
	})

	it('still answers an oversized body with the standard error', async () => {
		const { body } = await request(app.getHttpServer())
			.post('/api/v1/probe/raw')
			.set('content-type', 'application/json')
			.send(JSON.stringify({ data: 'x'.repeat(200_000) }))
			.expect(413)

		expect(body).toMatchObject({ error: true, statusCode: 413 })
	})
})
