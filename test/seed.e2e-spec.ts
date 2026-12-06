import { DatabaseService } from '../src/database/database.service.js'
import { seedAdmin, seedDemoData } from '../src/database/seedDemoData.js'
import { createApp } from './app.js'
import { useEnv } from './env.js'
import { assertCountersConsistent } from './helpers/assertCountersConsistent.js'
import { resetDatabase } from './resetDatabase.js'

const DEMO = { password: 'demo-password-123', production: false }

describe('Seed (e2e)', () => {
	const settings = useEnv()
	let db: DatabaseService
	let close: () => Promise<void>

	beforeAll(async () => {
		const app = await createApp()

		db = app.get(DatabaseService)
		close = async () => {
			settings.restore()
			await app.close()
		}
	})

	afterAll(() => close())

	beforeEach(() => resetDatabase(db))

	it('creates the demo data, and running it twice changes nothing (AC-5)', async () => {
		await seedDemoData(db, DEMO)

		const first = await Promise.all([
			db.branch.count(),
			db.user.count(),
			db.customer.count(),
			db.invoice.count(),
			db.invoiceItem.count(),
			db.payment.count(),
			db.paymentAttempt.count(),
			db.allocation.count(),
		])

		await seedDemoData(db, DEMO)

		const second = await Promise.all([
			db.branch.count(),
			db.user.count(),
			db.customer.count(),
			db.invoice.count(),
			db.invoiceItem.count(),
			db.payment.count(),
			db.paymentAttempt.count(),
			db.allocation.count(),
		])

		expect(second).toEqual(first)
		expect(first).toEqual([2, 4, 2, 4, 5, 1, 1, 1])
		await assertCountersConsistent(db)
	})

	it('seeds the named users, branches and the invoice mix', async () => {
		await seedDemoData(db, DEMO)

		const users = await db.user.findMany({
			include: { role: true, userBranches: { include: { branch: true } } },
		})
		const byEmail = new Map(users.map(user => [user.email, user]))

		expect(byEmail.get('asha@example.test')?.role.name).toBe('customer')
		expect(byEmail.get('ben@example.test')?.role.name).toBe('customer')
		expect(byEmail.get('admin@example.test')?.role.name).toBe('admin')
		expect(byEmail.get('staff@example.test')?.userBranches.map(row => row.branch.code)).toEqual([
			'MAIN',
		])

		const invoices = await db.invoice.findMany({
			include: { items: true, customer: true, branch: true },
		})
		const kinds = invoices.map(invoice => `${invoice.status}:${invoice.currency}`).sort()

		expect(kinds).toEqual(['OPEN:INR', 'OPEN:USD', 'PAID:INR', 'VOID:USD'])
		expect(new Set(invoices.map(invoice => invoice.customer.name)).size).toBe(2)
		expect(new Set(invoices.map(invoice => invoice.branch.code))).toEqual(
			new Set(['MAIN', 'NORTH']),
		)
		expect(invoices.find(invoice => invoice.number === 'INV-2026-0001')?.items).toHaveLength(2)

		for (const invoice of invoices)
			expect(invoice.items.reduce((sum, item) => sum + item.amountMinor, 0n)).toBe(
				invoice.totalMinor,
			)

		const attempt = await db.paymentAttempt.findFirstOrThrow()

		expect(attempt).toMatchObject({
			status: 'SUCCEEDED',
			gateway: 'STRIPE',
			providerReference: null,
			routingSnapshot: { gateway: 'stripe', reason: 'seed' },
		})
	})

	it('hashes the demo password with Argon2id and never keeps it as text', async () => {
		await seedDemoData(db, DEMO)

		const user = await db.user.findUniqueOrThrow({ where: { email: 'asha@example.test' } })

		expect(user.passwordHash.startsWith('$argon2id$')).toBe(true)
		expect(user.passwordHash).not.toContain(DEMO.password)
	})

	it('refuses demo data in production and without a password (AC-5)', async () => {
		await expect(seedDemoData(db, { ...DEMO, production: true })).rejects.toThrow(/production/)
		await expect(seedDemoData(db, { password: undefined, production: false })).rejects.toThrow(
			/SEED_DEMO_PASSWORD/,
		)
		expect(await db.invoice.count()).toBe(0)
	})

	it('creates the first admin once, with a hashed password (AC-9)', async () => {
		const options = { email: ' First.Admin@Example.test ', password: 'a-long-enough-password' }

		await seedAdmin(db, options)
		await seedAdmin(db, options)

		const admins = await db.user.findMany({ where: { role: { name: 'admin' } } })

		expect(admins).toHaveLength(1)
		expect(admins[0]?.email).toBe('first.admin@example.test')
		expect(admins[0]?.passwordHash.startsWith('$argon2id$')).toBe(true)
	})

	it('stops the first admin seed for a password that breaks the register rules (AC-9)', async () => {
		await expect(seedAdmin(db, { email: 'a@example.test', password: 'short' })).rejects.toThrow(
			/between 12 and 128/,
		)
		await expect(
			seedAdmin(db, { email: 'not-an-email', password: 'a-long-enough-password' }),
		).rejects.toThrow(/SEED_ADMIN_EMAIL/)
		expect(await db.user.count()).toBe(0)
	})
})
