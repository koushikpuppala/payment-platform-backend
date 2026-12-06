import type { INestApplication } from '@nestjs/common'
import { Clock } from '../src/common/clock/clock.js'
import { DatabaseService } from '../src/database/database.service.js'
import {
	AttemptStatus,
	Currency,
	InvoiceStatus,
	PaymentStatus,
} from '../src/generated/prisma/client.js'
import { TokenService } from '../src/common/auth/token.service.js'
import { SessionService } from '../src/modules/auth/session.service.js'
import { createApp } from './app.js'
import { useEnv } from './env.js'
import { assertCountersConsistent } from './helpers/assertCountersConsistent.js'
import { FakeAdapter, fakeRegistry } from './helpers/fakeGateway.js'
import { createSession, type TestSession, withBearer } from './helpers/signIn.js'
import { checkoutEvent, postWebhook } from './helpers/stripeWebhook.js'
import { TestClock } from './helpers/testClock.js'
import { resetDatabase } from './resetDatabase.js'

describe('Retry and multiple attempts (e2e)', () => {
	const settings = useEnv()
	const clock = new TestClock()
	const adapter = new FakeAdapter()
	let app: INestApplication
	let db: DatabaseService
	let asha: TestSession
	let invoiceId: string
	let keys = 0

	const pay = () => {
		keys += 1

		return withBearer(app, asha.accessToken)
			.post('/api/v1/payments')
			.set('Idempotency-Key', `retry-key-${keys.toString().padStart(6, '0')}`)
			.send({ invoiceId })
	}
	const attempts = () => db.paymentAttempt.findMany({ orderBy: { attemptNumber: 'asc' } })
	// The clock moves past the 15 minute access token, so the same customer gets a fresh session.
	const later = async (minutes: number) => {
		clock.advanceSeconds(minutes * 60)

		const now = clock.now()
		const session = await app
			.get(SessionService)
			.create(db, asha.userId, { clientIp: '127.0.0.1', userAgent: 'e2e-test', trusted: true }, now)

		asha = {
			...asha,
			accessToken: (await app.get(TokenService).signAccessToken(asha.userId, session.id)).token,
		}
	}

	beforeAll(async () => {
		settings.set({ GATEWAY_TIMEOUT_MS: '300' })
		app = await createApp({ probe: false, clock: clock as Clock, gateways: fakeRegistry(adapter) })
		db = app.get(DatabaseService)
	})

	afterAll(async () => {
		settings.restore()
		await app.close()
	})

	beforeEach(async () => {
		await resetDatabase(db)
		adapter.mode = 'ok'
		adapter.statusFails = false
		adapter.statuses.clear()
		asha = await createSession(app, { role: 'customer', name: 'Asha' })

		const customer = await db.customer.findFirstOrThrow()
		const branch = await db.branch.create({ data: { code: 'RT', name: 'RT' } })

		invoiceId = (
			await db.invoice.create({
				data: {
					number: 'INV-R',
					customerId: customer.id,
					branchId: branch.id,
					currency: Currency.INR,
					totalMinor: 50_000n,
					status: InvoiceStatus.OPEN,
					issuedAt: new Date('2026-11-01T00:00:00Z'),
				},
			})
		).id
	})

	afterEach(async () => {
		await assertCountersConsistent(db)
	})

	it('adds a new attempt after the provider says the old one expired, closing the old one first', async () => {
		const first = await pay().expect(201)
		const [one] = await attempts()

		adapter.statuses.set(one?.providerReference as string, {
			kind: 'expired',
			amountMinor: null,
			currency: null,
		})
		await later(32)

		const retry = await pay()

		expect(retry.status).toBe(201)
		expect(retry.body.result.paymentId).toBe(first.body.result.paymentId)

		const after = await attempts()

		expect(after.map(a => [a.attemptNumber, a.status])).toEqual([
			[1, AttemptStatus.FAILED],
			[2, AttemptStatus.PENDING],
		])
		expect(after[0]?.failureCode).toBe('expired')
		expect(await db.payment.count()).toBe(1)
	})

	it('does not start a retry when the provider says the old attempt was paid', async () => {
		const first = await pay().expect(201)
		const [one] = await attempts()

		adapter.statuses.set(one?.providerReference as string, {
			kind: 'paid',
			amountMinor: 50_000n,
			currency: 'INR',
		})
		await later(32)

		const retry = await pay()

		expect(retry.status).toBe(409)
		expect(retry.body.code).toBe('INVOICE_NOT_PAYABLE')
		expect(
			(await db.payment.findUniqueOrThrow({ where: { id: first.body.result.paymentId } })).status,
		).toBe(PaymentStatus.PAID)
		expect(await attempts()).toHaveLength(1)
		expect(await db.allocation.count()).toBe(1)
	})

	it('answers 503 and changes nothing when the provider cannot be asked', async () => {
		await pay().expect(201)
		adapter.statusFails = true
		await later(32)

		expect((await pay()).status).toBe(503)
		expect(await attempts()).toHaveLength(1)
		expect((await attempts())[0]?.status).toBe(AttemptStatus.PENDING)
	})

	it('keeps the old attempt and starts nothing new while the provider still says it is open', async () => {
		await pay().expect(201)
		await later(32)

		const again = await pay()

		expect(again.status).toBe(201)
		// The session has passed its expiry, so there is no page to open: the customer goes to the status page.
		expect(again.body.result.checkoutUrl).toBeNull()
		expect(await attempts()).toHaveLength(1)
	})

	it('closes the newer checkout when a late success for the older attempt pays the payment', async () => {
		await pay().expect(201)

		const [one] = await attempts()
		const expired = checkoutEvent('checkout.session.expired', {
			id: one?.providerReference as string,
			attemptId: one?.id,
			amountTotal: 50_000,
		})

		await postWebhook(app, expired.body, expired.header).expect(200)
		await pay().expect(201)

		const lateOld = checkoutEvent('checkout.session.completed', {
			id: one?.providerReference as string,
			attemptId: one?.id,
			amountTotal: 50_000,
		})

		await postWebhook(app, lateOld.body, lateOld.header).expect(200)

		const rows = await attempts()

		expect(rows.map(a => a.status)).toEqual([AttemptStatus.SUCCEEDED, AttemptStatus.FAILED])
		expect(rows[1]?.failureCode).toBe('payment_settled')
		expect(await db.payment.findFirstOrThrow()).toMatchObject({ status: PaymentStatus.PAID })
	})

	it('records two successful attempts, allocates once, and keeps the rest as excess', async () => {
		const first = await pay().expect(201)
		const [one] = await attempts()
		const expired = checkoutEvent('checkout.session.expired', {
			id: one?.providerReference as string,
			attemptId: one?.id,
			amountTotal: 50_000,
		})

		await postWebhook(app, expired.body, expired.header).expect(200)

		const second = await pay()

		expect(second.body.result.paymentId).toBe(first.body.result.paymentId)

		const [, two] = await attempts()
		const win = checkoutEvent('checkout.session.completed', {
			id: two?.providerReference as string,
			attemptId: two?.id,
			amountTotal: 50_000,
		})
		const lateOld = checkoutEvent('checkout.session.completed', {
			id: one?.providerReference as string,
			attemptId: one?.id,
			amountTotal: 50_000,
		})

		await postWebhook(app, win.body, win.header).expect(200)
		await postWebhook(app, lateOld.body, lateOld.header).expect(200)

		const payment = await db.payment.findUniqueOrThrow({
			where: { id: first.body.result.paymentId },
		})

		expect(payment).toMatchObject({
			status: PaymentStatus.PAID,
			collectedMinor: 100_000n,
			excessMinor: 50_000n,
		})
		expect(await db.allocation.count()).toBe(1)
		expect((await attempts()).map(a => a.status)).toEqual([
			AttemptStatus.SUCCEEDED,
			AttemptStatus.SUCCEEDED,
		])

		// The staff list shows the excess so it can be reviewed or refunded.
		const admin = await createSession(app, { role: 'admin' })
		const list = await withBearer(app, admin.accessToken).get('/api/v1/payments').expect(200)

		expect(list.body.result[0].excess).toEqual({ amount: 50_000, currency: 'INR' })
	})
})
