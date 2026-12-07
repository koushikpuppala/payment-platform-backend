import { readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants.js'
import type { INestApplication } from '@nestjs/common'
import request from 'supertest'
import { PERMISSION_KEYS, ROLE_GRANTS } from '../src/common/auth/permissions.js'
import { ALLOW_ANONYMOUS_KEY } from '../src/common/decorators/allowAnonymous.decorator.js'
import { ANY_SIGNED_IN_USER_KEY } from '../src/common/decorators/anySignedInUser.decorator.js'
import { IS_PUBLIC_KEY } from '../src/common/decorators/public.decorator.js'
import { REQUIRED_PERMISSION_KEY } from '../src/common/decorators/requirePermission.decorator.js'
import { DatabaseService } from '../src/database/database.service.js'
import { seedReferenceData } from '../src/database/seedReferenceData.js'
import { Currency, InvoiceStatus } from '../src/generated/prisma/client.js'
import { createApp } from './app.js'
import { FakeAdapter, fakeRegistry } from './helpers/fakeGateway.js'
import { createSession, type TestRole, withBearer } from './helpers/signIn.js'
import { resetDatabase } from './resetDatabase.js'

const ROLES: TestRole[] = ['customer', 'staff', 'admin']

describe('Roles, permissions and ownership (e2e)', () => {
	let app: INestApplication
	let db: DatabaseService
	const tokens = {} as Record<TestRole, string>

	const as = (role: TestRole) => withBearer(app, tokens[role])

	beforeAll(async () => {
		app = await createApp({ probe: false, gateways: fakeRegistry(new FakeAdapter()) })
		db = app.get(DatabaseService)
	})

	afterAll(() => app.close())

	beforeEach(async () => {
		await resetDatabase(db)

		for (const role of ROLES) tokens[role] = (await createSession(app, { role })).accessToken
	})

	describe('the seed (AC-1)', () => {
		it('holds the nine keys and the grants of the matrix', async () => {
			const keys = (await db.permission.findMany()).map(row => row.key).sort()

			expect(keys).toEqual([...PERMISSION_KEYS].sort())

			for (const role of ROLES) {
				const granted = (
					await db.rolePermission.findMany({
						where: { role: { name: role } },
						include: { permission: true },
					})
				)
					.map(row => row.permission.key)
					.sort()

				expect(granted, role).toEqual([...ROLE_GRANTS[role]].sort())
			}
		})

		it('is idempotent, and gives back only a grant that is missing', async () => {
			const before = await db.rolePermission.count()

			await seedReferenceData(db)
			await seedReferenceData(db)
			expect(await db.rolePermission.count()).toBe(before)
			expect(await db.permission.count()).toBe(12)

			await db.rolePermission.deleteMany({
				where: { role: { name: 'customer' }, permission: { key: 'invoices.read' } },
			})
			await seedReferenceData(db)
			expect(await db.rolePermission.count()).toBe(before)
		})
	})

	describe('the matrix, one route per key (AC-2, AC-6, AC-8)', () => {
		// A route for each key that has one today. The other keys are proved by the seed test above.
		const routes: {
			key: string
			call: (role: TestRole) => request.Test
			allowed: TestRole[]
		}[] = [
			{
				key: 'invoices.read',
				call: role => as(role).get('/api/v1/invoices'),
				allowed: ['customer', 'staff', 'admin'],
			},
			{
				key: 'payments.create',
				call: role =>
					as(role)
						.post('/api/v1/payments')
						.set('Idempotency-Key', 'matrix-key-0001')
						.send({ invoiceId: '0192f4b8-2a31-7c4e-8d55-6f1f1b0a7c10' }),
				allowed: ['customer'],
			},
			{
				key: 'payments.read',
				call: role => as(role).get('/api/v1/payments/0192f4b8-2a31-7c4e-8d55-6f1f1b0a7c10'),
				allowed: ['customer', 'staff', 'admin'],
			},
			{
				key: 'audit.read',
				call: role => as(role).get('/api/v1/audit-logs'),
				allowed: ['admin'],
			},
			{
				key: 'gateways.manage',
				call: role => as(role).get('/api/v1/gateways'),
				allowed: ['admin'],
			},
		]

		for (const route of routes)
			it(`${route.key}: ${route.allowed.join(', ')} may call it, the rest get 403`, async () => {
				for (const role of ROLES) {
					const { status } = await route.call(role)

					if (route.allowed.includes(role)) expect(status, role).not.toBe(403)
					else expect(status, role).toBe(403)
				}
			})

		it('answers 401 with no token on every protected route', async () => {
			for (const path of [
				'/api/v1/invoices',
				'/api/v1/payments/x',
				'/api/v1/audit-logs',
				'/api/v1/gateways',
			])
				expect((await request(app.getHttpServer()).get(path)).status, path).toBe(401)
		})

		it('lists the three gateway configs for an admin, with no secret', async () => {
			const { body } = await as('admin').get('/api/v1/gateways').expect(200)

			expect(
				body.result.map(
					(row: { gateway: string; enabled: boolean; weight: number; available: boolean }) => [
						row.gateway,
						row.enabled,
						row.weight,
					],
				),
			).toEqual([
				['STRIPE', true, 100],
				['RAZORPAY', false, 0],
				['CASHFREE', false, 0],
			])
			expect(body.result[0].health).toMatchObject({ status: 'HEALTHY', consecutiveFailures: 0 })
			expect(JSON.stringify(body)).not.toMatch(/key|secret/i)
		})

		it('lets any signed in user read /auth/me', async () => {
			for (const role of ROLES) await as(role).get('/api/v1/auth/me').expect(200)
		})

		it('takes a grant change on the very next request, with the same token (AC-2, AC-8)', async () => {
			await as('customer').get('/api/v1/invoices').expect(200)
			await db.rolePermission.deleteMany({
				where: { role: { name: 'customer' }, permission: { key: 'invoices.read' } },
			})
			await as('customer').get('/api/v1/invoices').expect(403)
			await seedReferenceData(db)
			await as('customer').get('/api/v1/invoices').expect(200)
		})
	})

	describe('ownership and branches (AC-4, AC-5)', () => {
		let branchA: string
		let branchB: string
		let ashaId: string
		let benId: string
		let staffUserId: string
		let invoiceOfAsha: string
		let invoiceOfBen: string
		let paymentOfAsha: string

		beforeEach(async () => {
			const asha = await createSession(app, { role: 'customer', name: 'Asha' })
			const ben = await createSession(app, { role: 'customer', name: 'Ben' })
			const staff = await createSession(app, { role: 'staff', name: 'Sam' })

			tokens.customer = asha.accessToken
			tokens.staff = staff.accessToken
			staffUserId = staff.userId
			ashaId = (await db.customer.findUniqueOrThrow({ where: { userId: asha.userId } })).id
			benId = (await db.customer.findUniqueOrThrow({ where: { userId: ben.userId } })).id
			branchA = (await db.branch.create({ data: { code: 'A', name: 'Branch A' } })).id
			branchB = (await db.branch.create({ data: { code: 'B', name: 'Branch B' } })).id

			const make = (number: string, customerId: string, branchId: string) =>
				db.invoice.create({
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

			invoiceOfAsha = (await make('INV-A', ashaId, branchA)).id
			invoiceOfBen = (await make('INV-B', benId, branchB)).id
			paymentOfAsha = (
				await db.payment.create({
					data: {
						customerId: ashaId,
						invoiceId: invoiceOfAsha,
						branchId: branchA,
						amountMinor: 50_000n,
						currency: Currency.INR,
					},
				})
			).id
		})

		it("answers 404 when a customer reads another customer's invoice or payment", async () => {
			await as('customer').get(`/api/v1/invoices/${invoiceOfAsha}`).expect(200)
			await as('customer').get(`/api/v1/invoices/${invoiceOfBen}`).expect(404)

			const benPayment = await db.payment.create({
				data: {
					customerId: benId,
					invoiceId: invoiceOfBen,
					branchId: branchB,
					amountMinor: 50_000n,
					currency: Currency.INR,
				},
			})

			await as('customer').get(`/api/v1/payments/${paymentOfAsha}`).expect(200)
			await as('customer').get(`/api/v1/payments/${benPayment.id}`).expect(404)
		})

		it('answers a staff user with no branch with an empty list and 404', async () => {
			const list = await as('staff').get('/api/v1/invoices').expect(200)

			expect(list.body.result).toEqual([])
			await as('staff').get(`/api/v1/invoices/${invoiceOfAsha}`).expect(404)
			await as('staff').get(`/api/v1/payments/${paymentOfAsha}`).expect(404)
		})

		it('shows staff only the invoices and payments of their own branches', async () => {
			await db.userBranch.create({ data: { userId: staffUserId, branchId: branchA } })

			const list = await as('staff').get('/api/v1/invoices').expect(200)

			expect(list.body.result.map((row: { id: string }) => row.id)).toEqual([invoiceOfAsha])
			await as('staff').get(`/api/v1/invoices/${invoiceOfAsha}`).expect(200)
			await as('staff').get(`/api/v1/invoices/${invoiceOfBen}`).expect(404)
			await as('staff').get(`/api/v1/payments/${paymentOfAsha}`).expect(200)
		})

		it('lets an admin read any invoice and payment', async () => {
			const list = await as('admin').get('/api/v1/invoices').expect(200)

			expect(list.body.result).toHaveLength(2)
			await as('admin').get(`/api/v1/invoices/${invoiceOfBen}`).expect(200)
			await as('admin').get(`/api/v1/payments/${paymentOfAsha}`).expect(200)
		})
	})

	describe('every route states its protection (AC-3)', () => {
		const modules = resolve(import.meta.dirname, '../src/modules')

		const controllerFiles = (dir: string): string[] =>
			readdirSync(dir, { withFileTypes: true }).flatMap(entry =>
				entry.isDirectory()
					? controllerFiles(join(dir, entry.name))
					: entry.name.endsWith('.controller.ts')
						? [join(dir, entry.name)]
						: [],
			)

		const declared = (target: object, key: string) => Reflect.getMetadata(key, target) !== undefined

		it('has exactly one of Public, AllowAnonymous, RequirePermission or AnySignedInUser on every route', async () => {
			const found: string[] = []
			const problems: string[] = []

			for (const file of controllerFiles(modules)) {
				const module = (await import(pathToFileURL(file).href)) as Record<string, new () => object>

				for (const Controller of Object.values(module)) {
					const proto = Controller.prototype as Record<string, unknown>

					for (const name of Object.getOwnPropertyNames(proto)) {
						const handler = proto[name]

						if (
							typeof handler !== 'function' ||
							Reflect.getMetadata(PATH_METADATA, handler) === undefined ||
							Reflect.getMetadata(METHOD_METADATA, handler) === undefined
						)
							continue

						const route = `${Controller.name}.${name}`
						const count = [
							IS_PUBLIC_KEY,
							ALLOW_ANONYMOUS_KEY,
							REQUIRED_PERMISSION_KEY,
							ANY_SIGNED_IN_USER_KEY,
						].filter(key => declared(handler, key) || declared(Controller, key)).length

						found.push(route)

						if (count !== 1) problems.push(`${route} states ${count} protections`)
					}
				}
			}

			// A scan that found nothing would pass by accident.
			expect(found.length).toBeGreaterThanOrEqual(14)
			expect(problems).toEqual([])
		})

		it('uses no @RequireRole anywhere under src/modules', async () => {
			const { readFileSync } = await import('node:fs')
			const offenders = controllerFiles(modules).filter(file =>
				readFileSync(file, 'utf8').includes('RequireRole'),
			)

			expect(offenders).toEqual([])
		})
	})
})
