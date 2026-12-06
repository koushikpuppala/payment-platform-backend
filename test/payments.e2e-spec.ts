import { createHash } from 'node:crypto'
import type { INestApplication } from '@nestjs/common'
import { Clock } from '../src/common/clock/clock.js'
import { DatabaseService } from '../src/database/database.service.js'
import {
	AttemptStatus,
	Currency,
	InvoiceStatus,
	PaymentStatus,
} from '../src/generated/prisma/client.js'
import { createApp } from './app.js'
import { useEnv } from './env.js'
import { FakeAdapter, fakeRegistry } from './helpers/fakeGateway.js'
import { assertCountersConsistent } from './helpers/assertCountersConsistent.js'
import { createSession, withBearer, type TestSession } from './helpers/signIn.js'
import { TestClock } from './helpers/testClock.js'
import { resetDatabase } from './resetDatabase.js'

const TIMEOUT_MS = 300
const key = (name: string) =>
	`${name}-${createHash('sha1').update(name).digest('hex').slice(0, 12)}`

describe('Payments: pay an invoice through Stripe (e2e)', () => {
	const settings = useEnv()
	const clock = new TestClock()
	const adapter = new FakeAdapter()
	let app: INestApplication
	let db: DatabaseService
	let asha: TestSession
	let ben: TestSession
	let staff: TestSession
	let branchId: string
	let ashaCustomerId: string
	let invoiceId: string

	const makeInvoice = (
		customerId: string,
		number: string,
		extra: { status?: InvoiceStatus; total?: bigint; currency?: Currency } = {},
	) =>
		db.invoice.create({
			data: {
				number,
				customerId,
				branchId,
				currency: extra.currency ?? Currency.INR,
				totalMinor: extra.total ?? 100_000n,
				status: extra.status ?? InvoiceStatus.OPEN,
				issuedAt: new Date('2026-11-01T00:00:00Z'),
				items: {
					create: [
						{ description: 'Plan', quantity: 1, unitAmountMinor: 100_000n, amountMinor: 100_000n },
					],
				},
			},
		})

	const pay = (
		session: TestSession,
		idempotencyKey: string | undefined,
		body: Record<string, unknown> = { invoiceId },
	) => {
		const call = withBearer(app, session.accessToken).post('/api/v1/payments').send(body)

		return idempotencyKey ? call.set('Idempotency-Key', idempotencyKey) : call
	}

	beforeAll(async () => {
		settings.set({ GATEWAY_TIMEOUT_MS: String(TIMEOUT_MS) })
		app = await createApp({ clock: clock as Clock, gateways: fakeRegistry(adapter) })
		db = app.get(DatabaseService)
	})

	afterAll(async () => {
		settings.restore()
		await app.close()
	})

	beforeEach(async () => {
		await resetDatabase(db)
		adapter.mode = 'ok'
		adapter.calls.length = 0
		asha = await createSession(app, { role: 'customer', name: 'Asha' })
		ben = await createSession(app, { role: 'customer', name: 'Ben' })
		staff = await createSession(app, { role: 'staff', name: 'Sam' })
		ashaCustomerId = (await db.customer.findUniqueOrThrow({ where: { userId: asha.userId } })).id
		branchId = (await db.branch.create({ data: { code: 'MAIN', name: 'Main' } })).id
		invoiceId = (await makeInvoice(ashaCustomerId, 'INV-1', { total: 80_000n })).id
	})

	afterEach(async () => {
		await assertCountersConsistent(db)
	})

	it('creates one payment and one Stripe attempt for the outstanding balance (AC-1, AC-2, AC-5)', async () => {
		// The body names the invoice only: an amount sent anyway is ignored by the validation whitelist.
		const response = await pay(asha, key('first'), { invoiceId })

		expect(response.status).toBe(201)
		expect(response.body.result).toMatchObject({
			status: 'PENDING',
			amount: { amount: 80_000, currency: 'INR' },
		})
		expect(response.body.result.checkoutUrl).toMatch(/^https:\/\/checkout\.stripe\.com\//)

		const payment = await db.payment.findUniqueOrThrow({
			where: { id: response.body.result.paymentId },
			include: { attempts: true },
		})

		expect(payment).toMatchObject({
			amountMinor: 80_000n,
			currency: Currency.INR,
			customerId: ashaCustomerId,
			branchId,
			status: PaymentStatus.PENDING,
		})
		expect(payment.attempts).toHaveLength(1)
		expect(payment.attempts[0]).toMatchObject({
			attemptNumber: 1,
			gateway: 'STRIPE',
			status: AttemptStatus.PENDING,
			routingSnapshot: { gateway: 'stripe', reason: 'weighted', weights: { stripe: 100 } },
		})
		expect(payment.attempts[0]?.providerReference).toMatch(/^cs_test_/)
		expect(payment.attempts[0]?.startedAt).toBeInstanceOf(Date)

		const [call] = adapter.calls

		expect(adapter.calls).toHaveLength(1)
		expect(call).toMatchObject({
			attemptId: payment.attempts[0]?.id,
			paymentId: payment.id,
			invoiceId,
			invoiceNumber: 'INV-1',
			amountMinor: 80_000n,
			currency: 'INR',
		})
		expect(call?.successUrl).toBe(`http://localhost:3000/payments/${payment.id}`)
		expect(call?.cancelUrl).toBe(`http://localhost:3000/invoices/${invoiceId}?payment=cancelled`)
		// 31 minutes from the attempt's own creation time, in Unix seconds.
		expect(call?.expiresAtSeconds).toBe(
			Math.floor(((payment.attempts[0]?.createdAt.getTime() ?? 0) + 31 * 60_000) / 1000),
		)
	})

	it('writes audit rows for the payment and the attempt in the same transaction (AC-3 cross child)', async () => {
		const response = await pay(asha, key('audit'))

		const rows = await db.auditLog.findMany({
			where: { entity: { in: ['payment', 'payment_attempt'] } },
		})

		// Create writes the payment and the attempt, and the provider answer writes the attempt's move to pending.
		expect(rows.map(row => row.entity).sort()).toEqual([
			'payment',
			'payment_attempt',
			'payment_attempt',
		])
		expect(rows.find(row => row.entity === 'payment')?.entityId).toBe(
			response.body.result.paymentId,
		)
		expect(JSON.stringify(rows)).not.toContain('sk_')
	})

	describe('idempotency (AC-3)', () => {
		it('returns the same payment and page for the same key and body, calling Stripe once', async () => {
			const first = await pay(asha, key('same'))
			const second = await pay(asha, key('same'))

			expect(second.status).toBe(201)
			expect(second.body.result).toEqual(first.body.result)
			expect(adapter.calls).toHaveLength(1)
			expect(await db.payment.count()).toBe(1)
			expect(await db.paymentAttempt.count()).toBe(1)
		})

		it('refuses the same key with a different body (422)', async () => {
			const other = await makeInvoice(ashaCustomerId, 'INV-2')

			await pay(asha, key('reused'))

			const response = await pay(asha, key('reused'), { invoiceId: other.id })

			expect(response.status).toBe(422)
			expect(response.body.code).toBe('IDEMPOTENCY_KEY_REUSED')
		})

		it('refuses a missing and a malformed key (400)', async () => {
			const missing = await pay(asha, undefined)
			const malformed = await pay(asha, 'short')

			expect(missing.status).toBe(400)
			expect(missing.body.code).toBe('IDEMPOTENCY_KEY_REQUIRED')
			expect(malformed.status).toBe(400)
			expect(malformed.body.code).toBe('IDEMPOTENCY_KEY_INVALID')
		})

		it('answers 409 in flight while the first call still waits on Stripe, then replays its failure', async () => {
			adapter.mode = 'hang'

			const first = pay(asha, key('flight')).then(response => response)
			await new Promise(resolve => setTimeout(resolve, 100))

			const during = await pay(asha, key('flight'))

			expect(during.status).toBe(409)
			expect(during.body.code).toBe('IDEMPOTENCY_KEY_IN_FLIGHT')

			const finished = await first

			expect(finished.status).toBe(504)

			const replayed = await pay(asha, key('flight'))

			expect(replayed.status).toBe(504)
			expect(replayed.body.code).toBe('GATEWAY_TIMEOUT')
			expect(adapter.calls).toHaveLength(1)
		})
	})

	describe('one live payment per invoice (AC-4)', () => {
		it('returns the live payment for a different key, with its own idempotency row', async () => {
			const first = await pay(asha, key('one-key'))
			const second = await pay(asha, key('two-key'))

			expect(second.body.result).toEqual(first.body.result)
			expect(adapter.calls).toHaveLength(1)
			expect(await db.payment.count()).toBe(1)
			expect(await db.idempotencyKey.count()).toBe(2)
		})

		it('creates one live payment from two parallel calls with different keys', async () => {
			const [one, two] = await Promise.all([pay(asha, key('par-one')), pay(asha, key('par-two'))])

			// The second call either meets the finished payment (201) or arrives while the first still waits on the
			// provider (409 in flight). Either way there is exactly one live payment and one provider call.
			const statuses = [one.status, two.status].sort()

			expect([
				[201, 201],
				[201, 409],
			]).toContainEqual(statuses)

			if (statuses[1] === 201) expect(one.body.result.paymentId).toBe(two.body.result.paymentId)
			else
				expect([one, two].find(r => r.status === 409)?.body.code).toBe('IDEMPOTENCY_KEY_IN_FLIGHT')

			expect(await db.payment.count()).toBe(1)
			expect(adapter.calls).toHaveLength(1)
		})

		it('adds attempt 2 to a failed payment for a new key', async () => {
			adapter.mode = 'hang'

			const failed = await pay(asha, key('fail-one'))

			expect(failed.status).toBe(504)

			adapter.mode = 'ok'

			const retry = await pay(asha, key('fail-two'))

			expect(retry.status).toBe(201)

			const attempts = await db.paymentAttempt.findMany({ orderBy: { attemptNumber: 'asc' } })

			expect(attempts.map(attempt => [attempt.attemptNumber, attempt.status])).toEqual([
				[1, AttemptStatus.FAILED],
				[2, AttemptStatus.PENDING],
			])
			expect(await db.payment.count()).toBe(1)
			expect((await db.payment.findFirstOrThrow()).status).toBe(PaymentStatus.PENDING)
		})

		it('finishes an attempt left in created past the timeout, with the same Stripe key', async () => {
			const payment = await db.payment.create({
				data: {
					customerId: ashaCustomerId,
					invoiceId,
					branchId,
					amountMinor: 80_000n,
					currency: Currency.INR,
				},
			})
			const attempt = await db.paymentAttempt.create({
				data: {
					paymentId: payment.id,
					attemptNumber: 1,
					gateway: 'STRIPE',
					amountMinor: 80_000n,
					currency: Currency.INR,
					routingSnapshot: { gateway: 'stripe', reason: 'default_stripe' },
					createdAt: clock.now(),
				},
			})

			const tooSoon = await pay(asha, key('stuck-one'))

			expect(tooSoon.status).toBe(409)
			expect(tooSoon.body.code).toBe('IDEMPOTENCY_KEY_IN_FLIGHT')

			clock.advanceSeconds(TIMEOUT_MS / 1000 + 1)

			const resumed = await pay(asha, key('stuck-two'))

			expect(resumed.status).toBe(201)
			expect(adapter.calls[0]?.attemptId).toBe(attempt.id)
			expect(
				(await db.paymentAttempt.findUniqueOrThrow({ where: { id: attempt.id } })).status,
			).toBe(AttemptStatus.PENDING)
		})
	})

	describe('provider failures (AC-7)', () => {
		it('answers 504 when Stripe hangs, marks attempt and payment failed, and keeps no transaction open', async () => {
			adapter.mode = 'hang'

			const response = await pay(asha, key('hang'))

			expect(response.status).toBe(504)
			expect(response.body.code).toBe('GATEWAY_TIMEOUT')

			const attempt = await db.paymentAttempt.findFirstOrThrow()

			expect(attempt).toMatchObject({ status: AttemptStatus.FAILED, failureCode: 'timeout' })
			expect((await db.payment.findFirstOrThrow()).status).toBe(PaymentStatus.FAILED)

			const open = await db.$queryRaw<{ n: bigint }[]>`
				SELECT count(*) AS n FROM pg_stat_activity
				WHERE datname = current_database() AND state = 'idle in transaction'`

			expect(open[0]?.n).toBe(0n)
		})

		it('answers 502 when Stripe refuses, and stores no raw provider text', async () => {
			adapter.mode = 'refuse'

			const response = await pay(asha, key('refuse'))

			expect(response.status).toBe(502)
			expect(response.body.code).toBe('GATEWAY_ERROR')
			expect(JSON.stringify(response.body)).not.toContain('raw provider detail')

			const attempt = await db.paymentAttempt.findFirstOrThrow()

			expect(attempt.failureCode).toBe('provider_error')
			expect(attempt.failureMessage ?? '').not.toContain('raw provider detail')
		})
	})

	describe('who may pay what (AC-2, AC-6)', () => {
		it("answers 404 for another customer's invoice and creates nothing", async () => {
			const response = await pay(ben, key('other'))

			expect(response.status).toBe(404)
			expect(await db.payment.count()).toBe(0)
		})

		it('answers 404 for an invoice that does not exist', async () => {
			const response = await pay(asha, key('missing'), {
				invoiceId: '0192f4b8-2a31-7c4e-8d55-6f1f1b0a7c10',
			})

			expect(response.status).toBe(404)
		})

		it('answers 403 for a staff token', async () => {
			const response = await pay(staff, key('staff'))

			expect(response.status).toBe(403)
		})

		it('answers 409 for a paid and a void invoice', async () => {
			const paid = await makeInvoice(ashaCustomerId, 'INV-P', { status: InvoiceStatus.PAID })
			const voided = await makeInvoice(ashaCustomerId, 'INV-V', { status: InvoiceStatus.VOID })

			for (const invoice of [paid, voided]) {
				const response = await pay(asha, key(`np-${invoice.number}`), { invoiceId: invoice.id })

				expect(response.status).toBe(409)
				expect(response.body.code).toBe('INVOICE_NOT_PAYABLE')
			}

			expect(await db.payment.count()).toBe(0)
		})

		it('refuses a body that is not a uuid (400)', async () => {
			const response = await pay(asha, key('bad-body'), { invoiceId: 'nope' })

			expect(response.status).toBe(400)
		})
	})
})
