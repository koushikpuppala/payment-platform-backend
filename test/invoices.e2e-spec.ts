import type { INestApplication } from '@nestjs/common'
import request from 'supertest'
import { DatabaseService } from '../src/database/database.service.js'
import { Currency, InvoiceStatus } from '../src/generated/prisma/client.js'
import { createApp } from './app.js'
import { useEnv } from './env.js'
import { createSession, withBearer, type TestSession } from './helpers/signIn.js'
import { resetDatabase } from './resetDatabase.js'

describe('Invoices (e2e)', () => {
	const settings = useEnv()
	let app: INestApplication
	let db: DatabaseService
	let asha: TestSession
	let ben: TestSession
	let branchId: string
	let ashaCustomerId: string
	let benCustomerId: string

	const makeInvoice = (
		customerId: string,
		number: string,
		extra: {
			status?: InvoiceStatus
			issuedAt: string
			dueAt?: string
			total?: bigint
			allocated?: bigint
			currency?: Currency
		},
	) =>
		db.invoice.create({
			data: {
				number,
				customerId,
				branchId,
				currency: extra.currency ?? Currency.INR,
				totalMinor: extra.total ?? 100_000n,
				allocatedMinor: extra.allocated ?? 0n,
				status: extra.status ?? InvoiceStatus.OPEN,
				issuedAt: new Date(extra.issuedAt),
				dueAt: extra.dueAt ? new Date(extra.dueAt) : null,
				items: {
					create: [
						{ description: 'First', quantity: 1, unitAmountMinor: 60_000n, amountMinor: 60_000n },
						{ description: 'Second', quantity: 2, unitAmountMinor: 20_000n, amountMinor: 40_000n },
					],
				},
			},
		})

	beforeAll(async () => {
		app = await createApp()
		db = app.get(DatabaseService)
	})

	afterAll(async () => {
		settings.restore()
		await app.close()
	})

	beforeEach(async () => {
		await resetDatabase(db)
		asha = await createSession(app, { role: 'customer', name: 'Asha' })
		ben = await createSession(app, { role: 'customer', name: 'Ben' })
		ashaCustomerId = (await db.customer.findUniqueOrThrow({ where: { userId: asha.userId } })).id
		benCustomerId = (await db.customer.findUniqueOrThrow({ where: { userId: ben.userId } })).id
		branchId = (await db.branch.create({ data: { code: 'MAIN', name: 'Main' } })).id
	})

	describe('GET /api/v1/invoices', () => {
		it("returns only the caller's invoices, newest issued first (AC-1)", async () => {
			await makeInvoice(ashaCustomerId, 'INV-1', { issuedAt: '2026-11-01T00:00:00Z' })
			await makeInvoice(ashaCustomerId, 'INV-2', { issuedAt: '2026-11-03T00:00:00Z' })
			await makeInvoice(benCustomerId, 'INV-3', { issuedAt: '2026-11-02T00:00:00Z' })

			const { body } = await withBearer(app, asha.accessToken).get('/api/v1/invoices').expect(200)

			expect(body.result.map((row: { number: string }) => row.number)).toEqual(['INV-2', 'INV-1'])
			expect(body.pagination.total).toBe(2)
			expect(body.result[0]).toMatchObject({
				total: { amount: 100_000, currency: 'INR' },
				outstanding: { amount: 100_000, currency: 'INR' },
				status: 'OPEN',
			})
		})

		it('paginates, filters by status and sorts (AC-1)', async () => {
			await makeInvoice(ashaCustomerId, 'INV-A', {
				issuedAt: '2026-11-01T00:00:00Z',
				dueAt: '2026-12-09T00:00:00Z',
			})
			await makeInvoice(ashaCustomerId, 'INV-B', {
				issuedAt: '2026-11-02T00:00:00Z',
				dueAt: '2026-12-01T00:00:00Z',
			})
			await makeInvoice(ashaCustomerId, 'INV-C', {
				issuedAt: '2026-11-03T00:00:00Z',
				status: InvoiceStatus.PAID,
				allocated: 100_000n,
			})
			const http = withBearer(app, asha.accessToken)
			const numbers = (body: { result: { number: string }[] }) => body.result.map(row => row.number)

			expect(numbers((await http.get('/api/v1/invoices?status=PAID').expect(200)).body)).toEqual([
				'INV-C',
			])
			expect(
				numbers((await http.get('/api/v1/invoices?sort=dueAt&status=OPEN').expect(200)).body),
			).toEqual(['INV-B', 'INV-A'])
			expect(numbers((await http.get('/api/v1/invoices?sort=-number').expect(200)).body)).toEqual([
				'INV-C',
				'INV-B',
				'INV-A',
			])

			const page = await http.get('/api/v1/invoices?sort=number&page=2&limit=2').expect(200)

			expect(numbers(page.body)).toEqual(['INV-C'])
			expect(page.body.pagination).toMatchObject({ page: 2, limit: 2, total: 3 })
		})

		it('refuses a sort on total, a bad status and a limit over 100 (AC-1)', async () => {
			const http = withBearer(app, asha.accessToken)

			await http.get('/api/v1/invoices?sort=total').expect(400)
			await http.get('/api/v1/invoices?status=nonsense').expect(400)
			await http.get('/api/v1/invoices?limit=101').expect(400)
		})

		it('is empty for a customer with no invoices', async () => {
			const { body } = await withBearer(app, ben.accessToken).get('/api/v1/invoices').expect(200)

			expect(body.result).toEqual([])
			expect(body.pagination.total).toBe(0)
		})
	})

	describe('GET /api/v1/invoices/:id', () => {
		it('returns the invoice with items, service reference and money fields (AC-2, AC-3)', async () => {
			const service = await db.serviceReference.create({
				data: { customerId: ashaCustomerId, code: 'ACC-1', label: 'Maintenance' },
			})
			const row = await makeInvoice(ashaCustomerId, 'INV-D', { issuedAt: '2026-11-01T00:00:00Z' })

			await db.invoice.update({ where: { id: row.id }, data: { serviceReferenceId: service.id } })

			const { body } = await withBearer(app, asha.accessToken)
				.get(`/api/v1/invoices/${row.id}`)
				.expect(200)

			expect(body.result).toMatchObject({
				id: row.id,
				number: 'INV-D',
				total: { amount: 100_000, currency: 'INR' },
				allocated: { amount: 0, currency: 'INR' },
				credited: { amount: 0, currency: 'INR' },
				outstanding: { amount: 100_000, currency: 'INR' },
				serviceReference: { code: 'ACC-1', label: 'Maintenance' },
			})
			expect(body.result.items).toHaveLength(2)
			expect(body.result.items[1]).toMatchObject({
				description: 'Second',
				quantity: 2,
				unitAmount: { amount: 20_000, currency: 'INR' },
				amount: { amount: 40_000, currency: 'INR' },
			})
		})

		it('shows outstanding 0 for paid and void invoices, and null without a service (AC-3)', async () => {
			const paid = await makeInvoice(ashaCustomerId, 'INV-P', {
				issuedAt: '2026-11-01T00:00:00Z',
				status: InvoiceStatus.PAID,
				allocated: 100_000n,
			})
			const voided = await makeInvoice(ashaCustomerId, 'INV-V', {
				issuedAt: '2026-11-02T00:00:00Z',
				status: InvoiceStatus.VOID,
			})
			const http = withBearer(app, asha.accessToken)
			const paidBody = (await http.get(`/api/v1/invoices/${paid.id}`).expect(200)).body.result
			const voidBody = (await http.get(`/api/v1/invoices/${voided.id}`).expect(200)).body.result

			expect(paidBody.outstanding.amount).toBe(0)
			expect(paidBody.allocated.amount).toBe(100_000)
			expect(paidBody.serviceReference).toBeNull()
			expect(voidBody.outstanding.amount).toBe(0)
		})

		it("answers another customer's id and a random id with the same 404 (AC-2, AC-8)", async () => {
			const theirs = await makeInvoice(benCustomerId, 'INV-B1', {
				issuedAt: '2026-11-01T00:00:00Z',
			})
			const http = withBearer(app, asha.accessToken)
			const other = await http.get(`/api/v1/invoices/${theirs.id}`).expect(404)
			const missing = await http
				.get('/api/v1/invoices/0192f4b8-2a31-7c4e-8d55-6f1f1b0a7c10')
				.expect(404)

			const same = (body: Record<string, unknown>) => ({
				...body,
				requestId: null,
				timestamp: null,
				endpoint: null,
			})

			expect(same(other.body)).toEqual(same(missing.body))
			expect(JSON.stringify(other.body)).not.toContain('INV-B1')
			expect(other.body.code).toBe('NOT_FOUND')
		})

		it('refuses an id that is not a uuid with 400', async () => {
			await withBearer(app, asha.accessToken).get('/api/v1/invoices/not-a-uuid').expect(400)
		})
	})

	describe('who may call (AC-4, spec 0006 child 0004 AC-4, AC-5)', () => {
		it('answers 401 without a token', async () => {
			const row = await makeInvoice(ashaCustomerId, 'INV-S', { issuedAt: '2026-11-01T00:00:00Z' })

			await request(app.getHttpServer()).get('/api/v1/invoices').expect(401)
			await request(app.getHttpServer()).get(`/api/v1/invoices/${row.id}`).expect(401)
			await withBearer(app, 'not-a-token').get('/api/v1/invoices').expect(401)
		})

		it('shows an admin every invoice, and a staff user with no branch none', async () => {
			const staff = await createSession(app, { role: 'staff' })
			const admin = await createSession(app, { role: 'admin' })
			const row = await makeInvoice(ashaCustomerId, 'INV-S', { issuedAt: '2026-11-01T00:00:00Z' })

			const all = await withBearer(app, admin.accessToken).get('/api/v1/invoices').expect(200)
			const none = await withBearer(app, staff.accessToken).get('/api/v1/invoices').expect(200)

			expect(all.body.result.map((invoice: { id: string }) => invoice.id)).toEqual([row.id])
			expect(none.body.result).toEqual([])
			await withBearer(app, admin.accessToken).get(`/api/v1/invoices/${row.id}`).expect(200)
			await withBearer(app, staff.accessToken).get(`/api/v1/invoices/${row.id}`).expect(404)
		})
	})
})
