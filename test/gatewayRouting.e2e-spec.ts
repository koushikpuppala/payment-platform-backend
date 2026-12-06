import type { INestApplication } from '@nestjs/common'
import { DatabaseService } from '../src/database/database.service.js'
import { Currency, InvoiceStatus } from '../src/generated/prisma/client.js'
import { createApp } from './app.js'
import { useEnv } from './env.js'
import { FakeAdapter, FakeRazorpayAdapter, fakeRegistry } from './helpers/fakeGateway.js'
import { createSession, type TestRole, withBearer } from './helpers/signIn.js'
import { resetDatabase } from './resetDatabase.js'

describe('Gateway configuration, health and routing (e2e)', () => {
	const settings = useEnv()
	const stripe = new FakeAdapter()
	const razorpay = new FakeRazorpayAdapter()
	let app: INestApplication
	let db: DatabaseService
	const tokens = {} as Record<TestRole, string>
	const as = (role: TestRole) => withBearer(app, tokens[role])
	const put = (gateway: string, body: object, role: TestRole = 'admin') =>
		as(role).put(`/api/v1/gateways/${gateway}`).send(body)
	let keys = 0
	const pay = async (currency: Currency = Currency.INR) => {
		keys += 1

		const customer = await db.customer.findFirstOrThrow()
		const branch = await db.branch.findFirstOrThrow()
		const invoice = await db.invoice.create({
			data: {
				number: `INV-${keys}`,
				customerId: customer.id,
				branchId: branch.id,
				currency,
				totalMinor: 50_000n,
				status: InvoiceStatus.OPEN,
				issuedAt: new Date('2026-11-01T00:00:00Z'),
			},
		})

		return as('customer')
			.post('/api/v1/payments')
			.set('Idempotency-Key', `route-key-${keys.toString().padStart(6, '0')}`)
			.send({ invoiceId: invoice.id })
	}

	beforeAll(async () => {
		settings.set({ GATEWAY_TIMEOUT_MS: '300' })
		app = await createApp({ probe: false, gateways: fakeRegistry(stripe, razorpay) })
		db = app.get(DatabaseService)
	})

	afterAll(async () => {
		settings.restore()
		await app.close()
	})

	beforeEach(async () => {
		await resetDatabase(db)
		stripe.mode = 'ok'
		razorpay.mode = 'ok'

		for (const role of ['customer', 'staff', 'admin'] as const)
			tokens[role] = (await createSession(app, { role })).accessToken

		await db.branch.create({ data: { code: 'RT', name: 'RT' } })
		await db.auditLog.deleteMany()
	})

	describe('changing a gateway (B-AC-1)', () => {
		it('lets an admin set weights, audits it, and shows health', async () => {
			const { body } = await put('RAZORPAY', { enabled: true, weight: 40 }).expect(200)

			expect(body.result).toMatchObject({
				gateway: 'RAZORPAY',
				enabled: true,
				weight: 40,
				available: true,
			})

			const row = await db.gatewayConfig.findUniqueOrThrow({ where: { gateway: 'RAZORPAY' } })

			expect(row.updatedById).not.toBeNull()

			const audit = await db.auditLog.findMany({ where: { entity: 'gateway_config' } })

			expect(audit).toHaveLength(1)
			expect(audit[0]?.newData).toMatchObject({ gateway: 'RAZORPAY', enabled: true, weight: 40 })
		})

		it('refuses an inconsistent pair, a gateway with no keys, the last gateway off, and bad input', async () => {
			expect((await put('RAZORPAY', { enabled: true, weight: 0 })).status).toBe(422)
			expect((await put('RAZORPAY', { enabled: false, weight: 10 })).status).toBe(422)
			// The test registry has no Cashfree adapter.
			expect((await put('CASHFREE', { enabled: true, weight: 10 })).status).toBe(422)
			expect((await put('STRIPE', { enabled: false, weight: 0 })).status).toBe(422)
			expect((await put('RAZORPAY', { enabled: true, weight: 101 })).status).toBe(400)
			expect((await put('NOPE', { enabled: true, weight: 1 })).status).toBe(400)
			expect(await db.auditLog.count()).toBe(0)
		})

		it('refuses staff and customers', async () => {
			expect((await put('RAZORPAY', { enabled: true, weight: 40 }, 'staff')).status).toBe(403)
			expect((await put('RAZORPAY', { enabled: true, weight: 40 }, 'customer')).status).toBe(403)
		})
	})

	describe('routing (B-AC-2, B-AC-4)', () => {
		it('sends USD to Stripe even when only Razorpay is enabled, and INR to Razorpay', async () => {
			await put('RAZORPAY', { enabled: true, weight: 50 }).expect(200)
			await put('STRIPE', { enabled: false, weight: 0 }).expect(200)

			const usd = await pay(Currency.USD)
			const inr = await pay()

			expect(usd.status).toBe(201)
			expect(usd.body.result.checkoutUrl).toMatch(/checkout\.stripe\.com/)
			expect(inr.body.result.checkoutUrl).toMatch(/rzp\.io/)
		})

		it('ignores a country sent by the browser', async () => {
			await put('RAZORPAY', { enabled: true, weight: 50 }).expect(200)
			await put('STRIPE', { enabled: false, weight: 0 }).expect(200)

			const customer = await db.customer.findFirstOrThrow()
			const branch = await db.branch.findFirstOrThrow()
			const invoice = await db.invoice.create({
				data: {
					number: 'INV-C',
					customerId: customer.id,
					branchId: branch.id,
					currency: Currency.USD,
					totalMinor: 50_000n,
					status: InvoiceStatus.OPEN,
					issuedAt: new Date('2026-11-01T00:00:00Z'),
				},
			})
			const response = await as('customer')
				.post('/api/v1/payments')
				.set('Idempotency-Key', 'route-country-0001')
				.send({ invoiceId: invoice.id, country: 'IN', gateway: 'RAZORPAY' })

			expect(response.status).toBe(400)
		})
	})

	describe('health (B-AC-3)', () => {
		it('counts failures, degrades at 3, goes down at 5, skips a down gateway, probes it again after the cool off, and a success recovers it', async () => {
			await put('RAZORPAY', { enabled: true, weight: 50 }).expect(200)
			await put('STRIPE', { enabled: false, weight: 0 }).expect(200)
			razorpay.mode = 'refuse'

			for (let i = 0; i < 3; i += 1) expect((await pay()).status).toBe(502)

			const degraded = await db.gatewayHealth.findUniqueOrThrow({ where: { gateway: 'RAZORPAY' } })

			expect(degraded).toMatchObject({
				status: 'DEGRADED',
				consecutiveFailures: 3,
				lastErrorCode: 'provider_error',
			})
			expect(degraded.lastFailureAt).toBeInstanceOf(Date)

			for (let i = 0; i < 2; i += 1) await pay()

			expect(
				(await db.gatewayHealth.findUniqueOrThrow({ where: { gateway: 'RAZORPAY' } })).status,
			).toBe('DOWN')
			// Nothing else is enabled for INR now, so a new payment is refused without calling Razorpay.
			const calls = razorpay.calls.length

			expect((await pay()).status).toBe(503)
			expect(razorpay.calls).toHaveLength(calls)

			// Stripe takes over once it is on again.
			await put('STRIPE', { enabled: true, weight: 100 }).expect(200)
			expect((await pay()).body.result.checkoutUrl).toMatch(/checkout\.stripe\.com/)

			const list = await as('admin').get('/api/v1/gateways').expect(200)
			const razor = list.body.result.find((g: { gateway: string }) => g.gateway === 'RAZORPAY')

			expect(razor.health).toMatchObject({
				status: 'DOWN',
				consecutiveFailures: 5,
				lastErrorCode: 'provider_error',
			})
		})

		it('probes a down gateway again after the cool off, and a success brings it back', async () => {
			await put('RAZORPAY', { enabled: true, weight: 50 }).expect(200)
			await put('STRIPE', { enabled: false, weight: 0 }).expect(200)
			await db.gatewayHealth.update({
				where: { gateway: 'RAZORPAY' },
				data: { status: 'DOWN', consecutiveFailures: 5, lastFailureAt: new Date() },
			})

			expect((await pay()).status).toBe(503)

			await db.gatewayHealth.update({
				where: { gateway: 'RAZORPAY' },
				data: { lastFailureAt: new Date(Date.now() - 2 * 60_000) },
			})

			expect((await pay()).status).toBe(201)
			expect(
				await db.gatewayHealth.findUniqueOrThrow({ where: { gateway: 'RAZORPAY' } }),
			).toMatchObject({ status: 'HEALTHY', consecutiveFailures: 0 })
		})

		it('saving the gateway settings resets a down gateway', async () => {
			await db.gatewayHealth.update({
				where: { gateway: 'STRIPE' },
				data: { status: 'DOWN', consecutiveFailures: 5, lastFailureAt: new Date() },
			})
			await put('STRIPE', { enabled: true, weight: 100 }).expect(200)

			expect(
				await db.gatewayHealth.findUniqueOrThrow({ where: { gateway: 'STRIPE' } }),
			).toMatchObject({ status: 'HEALTHY', consecutiveFailures: 0 })
		})

		it('resets a gateway to healthy after a success', async () => {
			await db.gatewayHealth.update({
				where: { gateway: 'STRIPE' },
				data: { status: 'DEGRADED', consecutiveFailures: 3 },
			})
			await pay().then(r => expect(r.status).toBe(201))

			expect(
				await db.gatewayHealth.findUniqueOrThrow({ where: { gateway: 'STRIPE' } }),
			).toMatchObject({
				status: 'HEALTHY',
				consecutiveFailures: 0,
			})
		})
	})
})
