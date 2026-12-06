import type { INestApplication } from '@nestjs/common'
import { DatabaseService } from '../src/database/database.service.js'
import {
	AttemptStatus,
	Currency,
	InvoiceStatus,
	PaymentEventOutcome,
	PaymentStatus,
} from '../src/generated/prisma/client.js'
import { createApp } from './app.js'
import { createSession, type TestSession, withBearer } from './helpers/signIn.js'
import { resetDatabase } from './resetDatabase.js'

describe('Staff payment search and failure review (e2e)', () => {
	let app: INestApplication
	let db: DatabaseService
	let staff: TestSession
	let admin: TestSession
	let asha: TestSession
	let branchA: string
	let branchB: string
	let paymentA: string
	let paymentB: string

	const as = (session: TestSession) => withBearer(app, session.accessToken)
	const ids = (body: { result: { id: string }[] }) => body.result.map(row => row.id)

	const makePayment = async (
		customerId: string,
		branchId: string,
		number: string,
		status: PaymentStatus,
		attempt: { status: AttemptStatus; reference: string; failureCode?: string },
		createdAt = '2026-11-10T00:00:00Z',
	) => {
		const invoice = await db.invoice.create({
			data: {
				number,
				customerId,
				branchId,
				currency: Currency.INR,
				totalMinor: 50_000n,
				status: InvoiceStatus.OPEN,
				issuedAt: new Date('2026-11-01T00:00:00Z'),
			},
		})
		const payment = await db.payment.create({
			data: {
				customerId,
				invoiceId: invoice.id,
				branchId,
				amountMinor: 50_000n,
				currency: Currency.INR,
				status,
				createdAt: new Date(createdAt),
			},
		})

		await db.paymentAttempt.create({
			data: {
				paymentId: payment.id,
				attemptNumber: 1,
				gateway: 'STRIPE',
				status: attempt.status,
				amountMinor: 50_000n,
				currency: Currency.INR,
				providerReference: attempt.reference,
				failureCode: attempt.failureCode,
				routingSnapshot: { gateway: 'stripe', reason: 'only_gateway' },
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
		staff = await createSession(app, { role: 'staff' })
		admin = await createSession(app, { role: 'admin' })
		asha = await createSession(app, {
			role: 'customer',
			name: 'Asha Rao',
			email: 'asha@example.com',
		})

		const ben = await createSession(app, { role: 'customer', name: 'Ben Cole' })
		const ashaId = (await db.customer.findUniqueOrThrow({ where: { userId: asha.userId } })).id
		const benId = (await db.customer.findUniqueOrThrow({ where: { userId: ben.userId } })).id

		branchA = (await db.branch.create({ data: { code: 'AAA', name: 'A' } })).id
		branchB = (await db.branch.create({ data: { code: 'BBB', name: 'B' } })).id
		await db.userBranch.create({ data: { userId: staff.userId, branchId: branchA } })
		paymentA = await makePayment(ashaId, branchA, 'INV-A', PaymentStatus.FAILED, {
			status: AttemptStatus.FAILED,
			reference: 'cs_test_A',
			failureCode: 'expired',
		})
		paymentB = await makePayment(
			benId,
			branchB,
			'INV-B',
			PaymentStatus.PENDING,
			{ status: AttemptStatus.PENDING, reference: 'cs_test_B' },
			'2026-11-12T00:00:00Z',
		)
	})

	describe('the list (AC-1 to AC-3)', () => {
		it("shows staff only their branch's payments, with the row fields", async () => {
			const { body } = await as(staff).get('/api/v1/payments').expect(200)

			expect(ids(body)).toEqual([paymentA])
			expect(body.result[0]).toMatchObject({
				status: 'FAILED',
				invoiceNumber: 'INV-A',
				customerName: 'Asha Rao',
				branchCode: 'AAA',
				attemptCount: 1,
				latestAttemptStatus: 'FAILED',
				latestGateway: 'STRIPE',
				latestFailureCode: 'expired',
			})
		})

		it('gives admin every branch and a staff user with no branch nothing', async () => {
			const none = await createSession(app, { role: 'staff' })

			expect(ids((await as(admin).get('/api/v1/payments').expect(200)).body).sort()).toEqual(
				[paymentA, paymentB].sort(),
			)
			expect((await as(none).get('/api/v1/payments').expect(200)).body.result).toEqual([])
		})

		it('filters by status, invoice number, provider reference, customer, failed attempt and dates', async () => {
			const get = async (query: string) =>
				ids((await as(admin).get(`/api/v1/payments?${query}`).expect(200)).body)

			expect(await get('status=FAILED')).toEqual([paymentA])
			expect(await get('invoiceNumber=inv-b')).toEqual([paymentB])
			expect(await get('providerReference=cs_test_A')).toEqual([paymentA])
			expect(await get('customer=ben')).toEqual([paymentB])
			expect(await get('customer=ASHA@EXAMPLE')).toEqual([paymentA])
			expect(await get('hasFailedAttempt=true')).toEqual([paymentA])
			expect(await get('from=2026-11-11T00:00:00Z')).toEqual([paymentB])
			expect(await get('to=2026-11-11T00:00:00Z')).toEqual([paymentA])
			expect(await get('status=FAILED&customer=ben')).toEqual([])
			expect(await get('providerReference=nothing')).toEqual([])
		})

		it('never lets a filter widen the scope', async () => {
			expect(
				ids((await as(staff).get('/api/v1/payments?providerReference=cs_test_B').expect(200)).body),
			).toEqual([])
		})

		it('refuses hasFailedAttempt=false, a one letter customer, a limit over 100, and an unknown sort', async () => {
			await as(admin).get('/api/v1/payments?hasFailedAttempt=false').expect(400)
			await as(admin).get('/api/v1/payments?customer=a').expect(400)
			await as(admin).get('/api/v1/payments?limit=101').expect(400)
			await as(admin).get('/api/v1/payments?sort=amount').expect(400)
		})

		it('sorts newest first by default, and by status', async () => {
			expect(ids((await as(admin).get('/api/v1/payments').expect(200)).body)).toEqual([
				paymentB,
				paymentA,
			])
			expect(
				ids((await as(admin).get('/api/v1/payments?sort=createdAt').expect(200)).body),
			).toEqual([paymentA, paymentB])
			// Enum order: pending before failed.
			expect(ids((await as(admin).get('/api/v1/payments?sort=status').expect(200)).body)).toEqual([
				paymentB,
				paymentA,
			])
		})

		it('shows a customer only their own payments', async () => {
			expect(ids((await as(asha).get('/api/v1/payments').expect(200)).body)).toEqual([paymentA])
		})
	})

	describe('the review (AC-4 to AC-6)', () => {
		it('shows the payment, invoice, attempts and events, flagged events first, with no payload', async () => {
			const attempt = await db.paymentAttempt.findFirstOrThrow({ where: { paymentId: paymentA } })

			await db.paymentEvent.createMany({
				data: [
					{
						gateway: 'STRIPE',
						dedupeKey: 'evt_1',
						eventType: 'checkout.session.expired',
						payload: { secret: 'must not appear' },
						paymentId: paymentA,
						attemptId: attempt.id,
						outcome: PaymentEventOutcome.APPLIED,
						receivedAt: new Date('2026-11-10T00:01:00Z'),
					},
					{
						gateway: 'STRIPE',
						dedupeKey: 'evt_2',
						eventType: 'checkout.session.completed',
						payload: { secret: 'must not appear' },
						paymentId: paymentA,
						attemptId: attempt.id,
						outcome: PaymentEventOutcome.FAILED,
						processingError: 'amount_mismatch',
						receivedAt: new Date('2026-11-10T00:02:00Z'),
					},
				],
			})

			const { body } = await as(staff).get(`/api/v1/payments/${paymentA}/review`).expect(200)

			expect(body.result).toMatchObject({
				id: paymentA,
				status: 'FAILED',
				amount: { amount: 50_000, currency: 'INR' },
				refunded: { amount: 0 },
				invoice: { number: 'INV-A', outstanding: { amount: 50_000 } },
				customerName: 'Asha Rao',
				branchCode: 'AAA',
			})
			expect(body.result.attempts[0]).toMatchObject({
				attemptNumber: 1,
				status: 'FAILED',
				failureCode: 'expired',
				providerReference: 'cs_test_A',
			})
			expect(
				body.result.events.map((e: { processingError: string | null }) => e.processingError),
			).toEqual(['amount_mismatch', null])
			expect(body.result.events[0].flagged).toBe(true)
			expect(JSON.stringify(body)).not.toContain('must not appear')
			expect(JSON.stringify(body)).not.toContain('payload')
		})

		it('answers 404 outside the scope or for a missing id, and 403 for a customer', async () => {
			await as(staff).get(`/api/v1/payments/${paymentB}/review`).expect(404)
			await as(staff)
				.get('/api/v1/payments/0192f4b8-2a31-7c4e-8d55-6f1f1b0a7c10/review')
				.expect(404)
			await as(asha).get(`/api/v1/payments/${paymentA}/review`).expect(403)
			await as(admin).get(`/api/v1/payments/${paymentB}/review`).expect(200)
		})
	})
})
