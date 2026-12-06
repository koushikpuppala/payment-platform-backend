import type { INestApplication } from '@nestjs/common'
import { DatabaseService } from '../src/database/database.service.js'
import {
	AttemptStatus,
	Currency,
	InvoiceStatus,
	PaymentStatus,
} from '../src/generated/prisma/client.js'
import { createApp } from './app.js'
import { createSession, type TestRole, withBearer } from './helpers/signIn.js'
import { resetDatabase } from './resetDatabase.js'

describe('Admin overview and payment filters (e2e)', () => {
	let app: INestApplication
	let db: DatabaseService
	const tokens = {} as Record<TestRole, string>
	const as = (role: TestRole) => withBearer(app, tokens[role])

	const makePayment = async (
		number: string,
		status: PaymentStatus,
		branchId: string,
		gateway: 'STRIPE' | 'RAZORPAY',
		failure?: string,
	) => {
		const customer = await db.customer.findFirstOrThrow()
		const invoice = await db.invoice.create({
			data: {
				number,
				customerId: customer.id,
				branchId,
				currency: Currency.INR,
				totalMinor: 10_000n,
				status: InvoiceStatus.OPEN,
				issuedAt: new Date('2026-11-01T00:00:00Z'),
			},
		})
		const payment = await db.payment.create({
			data: {
				customerId: customer.id,
				invoiceId: invoice.id,
				branchId,
				amountMinor: 10_000n,
				currency: Currency.INR,
				status,
			},
		})

		await db.paymentAttempt.create({
			data: {
				paymentId: payment.id,
				attemptNumber: 1,
				gateway,
				status: failure ? AttemptStatus.FAILED : AttemptStatus.PENDING,
				failureCode: failure,
				completedAt: failure ? new Date() : null,
				amountMinor: 10_000n,
				currency: Currency.INR,
				routingSnapshot: {},
			},
		})

		return payment.id
	}

	beforeAll(async () => {
		app = await createApp({ probe: false })
		db = app.get(DatabaseService)
	})

	afterAll(() => app.close())

	beforeEach(async () => {
		await resetDatabase(db)

		for (const role of ['customer', 'staff', 'admin'] as const)
			tokens[role] = (await createSession(app, { role, name: role })).accessToken
	})

	it('counts payments by status, lists gateway health, recent failures and dead jobs', async () => {
		const main = await db.branch.create({ data: { code: 'MAIN', name: 'Main' } })
		const other = await db.branch.create({ data: { code: 'OTHER', name: 'Other' } })

		await makePayment('INV-1', PaymentStatus.PAID, main.id, 'STRIPE')
		await makePayment('INV-2', PaymentStatus.FAILED, main.id, 'RAZORPAY', 'timeout')
		await makePayment('INV-3', PaymentStatus.FAILED, other.id, 'STRIPE', 'expired')
		await db.outboxEvent.create({
			data: { type: 'x', aggregateType: 't', aggregateId: 'a', payload: {}, status: 'DEAD' },
		})

		const { body } = await as('admin').get('/api/v1/admin/overview').expect(200)

		expect(body.result.windowDays).toBe(7)
		expect(
			Object.fromEntries(
				body.result.payments.map((p: { status: string; count: number }) => [p.status, p.count]),
			),
		).toEqual({
			PENDING: 0,
			PAID: 1,
			FAILED: 2,
			CANCELLED: 0,
		})
		expect(body.result.gateways).toHaveLength(3)
		expect(
			body.result.recentFailures.map((f: { failureCode: string }) => f.failureCode).sort(),
		).toEqual(['expired', 'timeout'])
		expect(body.result.recentFailures[0]).toMatchObject({
			invoiceNumber: expect.stringMatching(/^INV-/),
		})
		expect(body.result.deadJobs).toBe(1)
		expect(JSON.stringify(body)).not.toMatch(/secret|payload/i)
	})

	it('refuses staff and customers', async () => {
		await as('staff').get('/api/v1/admin/overview').expect(403)
		await as('customer').get('/api/v1/admin/overview').expect(403)
	})

	it('filters the payment list by gateway and by branch code', async () => {
		const main = await db.branch.create({ data: { code: 'MAIN', name: 'Main' } })
		const other = await db.branch.create({ data: { code: 'OTHER', name: 'Other' } })
		const a = await makePayment('INV-A', PaymentStatus.PENDING, main.id, 'STRIPE')
		const b = await makePayment('INV-B', PaymentStatus.PENDING, other.id, 'RAZORPAY')
		const ids = async (query: string) =>
			(await as('admin').get(`/api/v1/payments?${query}`).expect(200)).body.result.map(
				(row: { id: string }) => row.id,
			)

		expect(await ids('gateway=RAZORPAY')).toEqual([b])
		expect(await ids('branch=MAIN')).toEqual([a])
		expect(await ids('gateway=RAZORPAY&branch=MAIN')).toEqual([])
		await as('admin').get('/api/v1/payments?gateway=NOPE').expect(400)
	})
})
