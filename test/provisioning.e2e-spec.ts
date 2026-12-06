import type { INestApplication } from '@nestjs/common'
import request from 'supertest'
import { DatabaseService } from '../src/database/database.service.js'
import { Currency, InvoiceStatus } from '../src/generated/prisma/client.js'
import { createApp } from './app.js'
import { createSession, type TestRole, withBearer } from './helpers/signIn.js'
import { resetDatabase } from './resetDatabase.js'

const PASSWORD = 'a long enough password 1'

describe('Branches and staff provisioning (e2e)', () => {
	let app: INestApplication
	let db: DatabaseService
	const tokens = {} as Record<TestRole, string>

	const as = (role: TestRole) => withBearer(app, tokens[role])
	const logIn = async (email: string, password = PASSWORD) =>
		(
			await request(app.getHttpServer())
				.post('/api/v1/auth/login')
				.send({ email, password })
				.expect(200)
		).body.result.tokens.accessToken as string
	const makeBranch = async (code: string) =>
		(
			await as('admin')
				.post('/api/v1/branches')
				.send({ code, name: `Branch ${code}` })
				.expect(201)
		).body.result.id as string
	const makeStaff = (email: string, branchIds: string[]) =>
		as('admin').post('/api/v1/users').send({ email, password: PASSWORD, role: 'staff', branchIds })

	beforeAll(async () => {
		app = await createApp({ probe: false })
		db = app.get(DatabaseService)
	})

	afterAll(() => app.close())

	beforeEach(async () => {
		await resetDatabase(db)

		for (const role of ['customer', 'staff', 'admin'] as const)
			tokens[role] = (await createSession(app, { role })).accessToken
	})

	describe('branches (AC-4)', () => {
		it('creates, lists, renames and deactivates a branch, and never changes its code', async () => {
			const id = await makeBranch('MAIN')

			const list = await as('admin').get('/api/v1/branches').expect(200)

			expect(list.body.result).toMatchObject([
				{ id, code: 'MAIN', name: 'Branch MAIN', active: true },
			])

			const renamed = await as('admin')
				.patch(`/api/v1/branches/${id}`)
				.send({ name: 'Head office', active: false })
				.expect(200)

			expect(renamed.body.result).toMatchObject({
				code: 'MAIN',
				name: 'Head office',
				active: false,
			})
			expect(
				(await as('admin').get('/api/v1/branches?active=false').expect(200)).body.result,
			).toHaveLength(1)
			expect(
				(await as('admin').get('/api/v1/branches?active=true').expect(200)).body.result,
			).toHaveLength(0)

			// The code is not part of the update body.
			await as('admin').patch(`/api/v1/branches/${id}`).send({ code: 'OTHER' }).expect(400)
			expect((await db.branch.findUniqueOrThrow({ where: { id } })).code).toBe('MAIN')
		})

		it('refuses a repeated code, a bad code, and an unknown branch', async () => {
			await makeBranch('MAIN')

			const again = await as('admin').post('/api/v1/branches').send({ code: 'MAIN', name: 'x' })

			expect(again.status).toBe(409)
			expect(again.body.code).toBe('CONFLICT')

			for (const code of ['a', 'lower', 'WAY_TOO_LONG_CODE_X', 'BAD CODE'])
				await as('admin').post('/api/v1/branches').send({ code, name: 'x' }).expect(400)

			const missing = await as('admin')
				.patch('/api/v1/branches/0192f4b8-2a31-7c4e-8d55-6f1f1b0a7c10')
				.send({ name: 'x' })

			expect(missing.status).toBe(404)
			expect(missing.body.code).toBe('BRANCH_NOT_FOUND')
		})
	})

	describe('creating staff and admin (AC-1, AC-2)', () => {
		it('creates a staff user who signs in and sees only their branch (AC-7 happy path)', async () => {
			const branchA = await makeBranch('AAA')
			const branchB = await makeBranch('BBB')
			const customer = await db.customer.findFirstOrThrow()
			const make = (number: string, branchId: string) =>
				db.invoice.create({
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
			const invoiceA = await make('INV-A', branchA)
			const invoiceB = await make('INV-B', branchB)

			const created = await makeStaff('Sam@Example.com', [branchA])

			expect(created.status).toBe(201)
			expect(created.body.result).toMatchObject({
				email: 'sam@example.com',
				role: 'staff',
				status: 'ACTIVE',
				branchIds: [branchA],
			})
			expect(JSON.stringify(created.body)).not.toContain(PASSWORD)
			expect(JSON.stringify(created.body)).not.toContain('passwordHash')
			expect(await db.customer.count({ where: { userId: created.body.result.id } })).toBe(0)

			const staff = withBearer(app, await logIn('sam@example.com'))
			const list = await staff.get('/api/v1/invoices').expect(200)

			expect(list.body.result.map((row: { id: string }) => row.id)).toEqual([invoiceA.id])
			await staff.get(`/api/v1/invoices/${invoiceA.id}`).expect(200)
			await staff.get(`/api/v1/invoices/${invoiceB.id}`).expect(404)

			const payment = (branchId: string, invoiceId: string) =>
				db.payment.create({
					data: {
						customerId: customer.id,
						invoiceId,
						branchId,
						amountMinor: 10_000n,
						currency: Currency.INR,
					},
				})
			const paymentA = await payment(branchA, invoiceA.id)
			const paymentB = await payment(branchB, invoiceB.id)

			await staff.get(`/api/v1/payments/${paymentA.id}`).expect(200)
			await staff.get(`/api/v1/payments/${paymentB.id}`).expect(404)

			// Move the staff user to branch B: the next request, same token, reflects it (AC-3, AC-7).
			await as('admin')
				.put(`/api/v1/users/${created.body.result.id}/branches`)
				.send({ branchIds: [branchB] })
				.expect(200)

			await staff.get(`/api/v1/invoices/${invoiceA.id}`).expect(404)
			await staff.get(`/api/v1/invoices/${invoiceB.id}`).expect(200)
			await staff.get(`/api/v1/payments/${paymentA.id}`).expect(404)
			await staff.get(`/api/v1/payments/${paymentB.id}`).expect(200)
		})

		it('creates an admin with no branches, who sees everything', async () => {
			const created = await as('admin')
				.post('/api/v1/users')
				.send({ email: 'root@example.com', password: PASSWORD, role: 'admin', branchIds: [] })

			expect(created.status).toBe(201)
			expect(created.body.result).toMatchObject({ role: 'admin', branchIds: [] })

			await withBearer(app, await logIn('root@example.com'))
				.get('/api/v1/gateways')
				.expect(200)
		})

		it('refuses a taken email in any letter case (409)', async () => {
			const branch = await makeBranch('AAA')

			await makeStaff('sam@example.com', [branch]).expect(201)

			const again = await makeStaff('SAM@EXAMPLE.COM', [branch])

			expect(again.status).toBe(409)
			expect(again.body.code).toBe('EMAIL_TAKEN')
		})

		it('answers 422 ROLE_NOT_ALLOWED for any role but staff and admin', async () => {
			const branch = await makeBranch('AAA')

			for (const role of ['customer', 'root', '']) {
				const response = await as('admin')
					.post('/api/v1/users')
					.send({ email: 'x@example.com', password: PASSWORD, role, branchIds: [branch] })

				expect(response.status, role).toBe(422)
				expect(response.body.code, role).toBe('ROLE_NOT_ALLOWED')
			}

			expect(await db.user.count({ where: { email: 'x@example.com' } })).toBe(0)
		})

		it('checks the branch rules for each role', async () => {
			const active = await makeBranch('AAA')
			const inactive = await makeBranch('OFF')

			await as('admin').patch(`/api/v1/branches/${inactive}`).send({ active: false }).expect(200)

			const noBranch = await makeStaff('a@example.com', [])
			const unknown = await makeStaff('b@example.com', ['0192f4b8-2a31-7c4e-8d55-6f1f1b0a7c10'])
			const off = await makeStaff('c@example.com', [active, inactive])
			const adminWithBranch = await as('admin')
				.post('/api/v1/users')
				.send({ email: 'd@example.com', password: PASSWORD, role: 'admin', branchIds: [active] })

			expect([noBranch.status, noBranch.body.code]).toEqual([422, 'UNPROCESSABLE'])
			expect([unknown.status, unknown.body.code]).toEqual([404, 'BRANCH_NOT_FOUND'])
			expect([off.status, off.body.code]).toEqual([409, 'BRANCH_INACTIVE'])
			expect([adminWithBranch.status, adminWithBranch.body.code]).toEqual([422, 'UNPROCESSABLE'])
			expect(
				await db.user.count({
					where: { email: { in: ['a', 'b', 'c', 'd'].map(l => `${l}@example.com`) } },
				}),
			).toBe(0)
		})

		it('refuses a short password and a malformed body (400)', async () => {
			const branch = await makeBranch('AAA')

			await as('admin')
				.post('/api/v1/users')
				.send({ email: 'x@example.com', password: 'short', role: 'staff', branchIds: [branch] })
				.expect(400)
			await as('admin')
				.post('/api/v1/users')
				.send({ email: 'not-an-email', password: PASSWORD, role: 'staff', branchIds: [branch] })
				.expect(400)
			await as('admin')
				.post('/api/v1/users')
				.send({ email: 'x@example.com', password: PASSWORD, role: 'staff', branchIds: ['nope'] })
				.expect(400)
		})
	})

	describe('replacing and listing (AC-3, AC-5)', () => {
		it('replaces the set, and refuses an admin, a customer, an unknown user and bad branches', async () => {
			const one = await makeBranch('AAA')
			const two = await makeBranch('BBB')
			const off = await makeBranch('OFF')
			const staff = (await makeStaff('sam@example.com', [one])).body.result.id as string

			await as('admin').patch(`/api/v1/branches/${off}`).send({ active: false }).expect(200)

			const replaced = await as('admin')
				.put(`/api/v1/users/${staff}/branches`)
				.send({ branchIds: [one, two] })
				.expect(200)

			expect([...replaced.body.result.branchIds].sort()).toEqual([one, two].sort())
			expect(await db.userBranch.count({ where: { userId: staff } })).toBe(2)

			const adminUser = await db.user.findFirstOrThrow({ where: { role: { name: 'admin' } } })
			const customerUser = await db.user.findFirstOrThrow({ where: { role: { name: 'customer' } } })

			for (const id of [adminUser.id, customerUser.id])
				expect(
					(
						await as('admin')
							.put(`/api/v1/users/${id}/branches`)
							.send({ branchIds: [one] })
					).status,
				).toBe(422)

			expect(
				(
					await as('admin')
						.put('/api/v1/users/0192f4b8-2a31-7c4e-8d55-6f1f1b0a7c10/branches')
						.send({ branchIds: [one] })
				).status,
			).toBe(404)
			expect(
				(await as('admin').put(`/api/v1/users/${staff}/branches`).send({ branchIds: [] })).status,
			).toBe(422)
			expect(
				(
					await as('admin')
						.put(`/api/v1/users/${staff}/branches`)
						.send({ branchIds: [off] })
				).status,
			).toBe(409)
			// A refused change leaves the old set in place.
			expect(await db.userBranch.count({ where: { userId: staff } })).toBe(2)
		})

		it('lists staff and admin users with their branch ids, filtered by role, never customers', async () => {
			const branch = await makeBranch('AAA')

			await makeStaff('sam@example.com', [branch]).expect(201)

			const all = await as('admin').get('/api/v1/users').expect(200)
			const staffOnly = await as('admin').get('/api/v1/users?role=staff').expect(200)

			expect(all.body.result.every((user: { role: string }) => user.role !== 'customer')).toBe(true)
			expect(all.body.result.length).toBe(3)
			expect(staffOnly.body.result.map((user: { email: string }) => user.email)).toContain(
				'sam@example.com',
			)
			expect(staffOnly.body.result.every((user: { role: string }) => user.role === 'staff')).toBe(
				true,
			)
			expect(JSON.stringify(all.body)).not.toContain('passwordHash')
			await as('admin').get('/api/v1/users?role=customer').expect(400)
		})
	})

	describe('who may call (AC-6)', () => {
		it('answers 403 to a customer and a staff user on every admin route, and 401 with no token', async () => {
			const id = '0192f4b8-2a31-7c4e-8d55-6f1f1b0a7c10'
			const calls = (role: TestRole) => [
				as(role).post('/api/v1/branches').send({ code: 'ZZZ', name: 'x' }),
				as(role).get('/api/v1/branches'),
				as(role).patch(`/api/v1/branches/${id}`).send({ name: 'x' }),
				as(role)
					.post('/api/v1/users')
					.send({ email: 'x@example.com', password: PASSWORD, role: 'admin', branchIds: [] }),
				as(role).get('/api/v1/users'),
				as(role)
					.put(`/api/v1/users/${id}/branches`)
					.send({ branchIds: [id] }),
			]

			for (const role of ['customer', 'staff'] as const)
				for (const call of calls(role)) expect((await call).status, role).toBe(403)

			expect((await request(app.getHttpServer()).get('/api/v1/users')).status).toBe(401)
			expect(await db.branch.count()).toBe(0)
			expect(await db.user.count({ where: { email: 'x@example.com' } })).toBe(0)
		})

		it('keeps public register to customers: role and branchIds are refused with 400, and no staff appears', async () => {
			const before = await db.user.count({ where: { role: { name: { not: 'customer' } } } })

			for (const extra of [{ role: 'admin' }, { role: 'staff' }, { branchIds: [] }]) {
				const response = await request(app.getHttpServer())
					.post('/api/v1/auth/register')
					.send({ name: 'Eve', email: 'eve@example.com', password: PASSWORD, ...extra })

				expect(response.status).toBe(400)
				expect(response.body.code).toBe('VALIDATION_FAILED')
			}

			await request(app.getHttpServer())
				.post('/api/v1/auth/register')
				.send({ name: 'Eve', email: 'eve@example.com', password: PASSWORD })
				.expect(201)

			expect(await db.user.count({ where: { role: { name: { not: 'customer' } } } })).toBe(before)
			expect(
				(
					await db.user.findUniqueOrThrow({
						where: { email: 'eve@example.com' },
						include: { role: true },
					})
				).role.name,
			).toBe('customer')
		})
	})

	describe('audit (AC-7)', () => {
		it('writes one audit row for each change, with no password or email in it', async () => {
			const one = await makeBranch('AAA')
			const two = await makeBranch('BBB')
			const staff = (await makeStaff('sam@example.com', [one])).body.result.id as string

			await as('admin').patch(`/api/v1/branches/${one}`).send({ name: 'Renamed' }).expect(200)
			await as('admin')
				.put(`/api/v1/users/${staff}/branches`)
				.send({ branchIds: [two] })
				.expect(200)

			const rows = await db.auditLog.findMany({
				where: { entity: { in: ['branch', 'user'] } },
				orderBy: { createdAt: 'asc' },
			})

			expect(rows.map(row => `${row.action} ${row.entity}`)).toEqual([
				'CREATE branch',
				'CREATE branch',
				'CREATE user',
				'UPDATE branch',
				'UPDATE user',
			])
			expect(rows.at(-1)).toMatchObject({
				entityId: staff,
				oldData: { branchIds: [one] },
				newData: { branchIds: [two] },
			})

			const text = JSON.stringify(rows)

			expect(text).not.toContain(PASSWORD)
			expect(text).not.toContain('sam@example.com')
			expect(text).not.toContain('passwordHash')
			expect(rows.every(row => row.actor?.startsWith('user:'))).toBe(true)
		})

		it('writes nothing for a refused change', async () => {
			const before = await db.auditLog.count()

			await makeStaff('sam@example.com', []).expect(422)
			expect(await db.auditLog.count()).toBe(before)
		})
	})
})
