import type { INestApplication } from '@nestjs/common'
import request from 'supertest'
import { DatabaseService } from '../src/database/database.service.js'
import { createApp } from './app.js'

describe('Notes (e2e)', () => {
	let app: INestApplication
	let db: DatabaseService

	const http = () => request(app.getHttpServer())

	beforeAll(async () => {
		app = await createApp()
		db = app.get(DatabaseService)
	})

	beforeEach(async () => {
		await db.auditLog.deleteMany()
		await db.note.deleteMany()
	})

	afterAll(() => app.close())

	it('creates, reads, updates and deletes a note', async () => {
		const created = await http()
			.post('/api/v1/notes')
			.send({ title: 'First', content: 'Hello' })
			.expect(201)
		const id: string = created.body.result.id

		expect(created.body).toMatchObject({
			message: 'Note created successfully.',
			result: { title: 'First' },
		})

		await http().get(`/api/v1/notes/${id}`).expect(200)

		const updated = await http().patch(`/api/v1/notes/${id}`).send({ title: 'Renamed' }).expect(200)

		expect(updated.body.result).toMatchObject({ title: 'Renamed', content: 'Hello' })

		await http().delete(`/api/v1/notes/${id}`).expect(200)
		await http().get(`/api/v1/notes/${id}`).expect(404)
	})

	it('lists newest first with pagination, and search filters by title', async () => {
		for (const title of ['alpha', 'beta', 'gamma'])
			await http().post('/api/v1/notes').send({ title })

		const page = await http().get('/api/v1/notes?page=1&limit=2').expect(200)

		expect(page.body.result.map((note: { title: string }) => note.title)).toEqual(['gamma', 'beta'])
		expect(page.body.pagination).toEqual({ page: 1, limit: 2, total: 3, totalPages: 2 })

		const found = await http().get('/api/v1/notes?search=ALP').expect(200)

		expect(found.body.result).toHaveLength(1)
	})

	it('shows a new note in the list right after it is created (cache is cleared)', async () => {
		await http().get('/api/v1/notes').expect(200)
		await http().post('/api/v1/notes').send({ title: 'Fresh' }).expect(201)

		const list = await http().get('/api/v1/notes').expect(200)

		expect(list.body.result).toHaveLength(1)
	})

	it('rejects bad input with a 400 that names the problem', async () => {
		const { body } = await http().post('/api/v1/notes').send({ title: '', extra: true }).expect(400)

		expect(body).toMatchObject({ error: true, statusCode: 400 })
		expect(body.message).toContain('title')
	})

	it('answers 400 for an id that is not a UUID and 404 for an unknown one', async () => {
		await http().get('/api/v1/notes/not-a-uuid').expect(400)
		await http().get('/api/v1/notes/00000000-0000-4000-8000-000000000000').expect(404)
		await http()
			.patch('/api/v1/notes/00000000-0000-4000-8000-000000000000')
			.send({ title: 'x' })
			.expect(404)
	})
})
