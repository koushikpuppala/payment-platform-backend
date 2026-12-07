import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import type { INestApplication } from '@nestjs/common'
import pg from 'pg'
import { DatabaseService } from '../src/database/database.service.js'
import { seedReferenceData } from '../src/database/seedReferenceData.js'
import { createApp } from './app.js'
import { assertCountersConsistent, findCounterDrift } from './helpers/assertCountersConsistent.js'
import { resetDatabase } from './resetDatabase.js'

/**
 * Proves the rules of spec 0002 at the database level. Every constraint test sends raw SQL to PostgreSQL, so no
 * service can hide a missing rule, and expects the exact SQLSTATE and the exact constraint name: a row refused by
 * the wrong rule must not pass. Codes: 23505 unique, 23514 check, 23503 foreign key.
 *
 * A row that breaks several CHECKs reports the first one by name (Postgres sorts them), so each bad row below is
 * built to break only the rule it names, or to break it first.
 */

const UNIQUE = '23505'
const CHECK = '23514'
const FOREIGN_KEY = '23503'

type Row = Record<string, unknown>
type Invoice = { id: string; customerId: string; branchId: string; currency: string; total: number }
type Payment = { id: string; invoice: Invoice; amount: number; currency: string }
type Attempt = { id: string; payment: Payment; gateway: string; amount: number; currency: string }
type World = {
	userId: string
	customerId: string
	branchId: string
	adminId: string
	invoice: Invoice
	payment: Payment
	attempt: Attempt
}

let app: INestApplication
let db: DatabaseService
let client: pg.Client
let counter = 0

const next = () => ++counter

const databaseUrl = (): string => {
	const url = process.env.DATABASE_URL

	if (!url) throw new Error('DATABASE_URL is not set.')

	return url
}

/** Inserts one row with raw SQL, giving it an id (Prisma makes ids in the app, the database does not). */
const insert = async (table: string, row: Row): Promise<string> => {
	const data = { id: randomUUID(), ...row }
	const columns = Object.keys(data)
	const marks = columns.map((_, index) => `$${index + 1}`).join(', ')
	const result = await client.query<{ id: string }>(
		`INSERT INTO ${table} (${columns.join(', ')}) VALUES (${marks}) RETURNING id`,
		Object.values(data),
	)

	return result.rows[0]?.id ?? ''
}

const run = (text: string, params: unknown[] = []) => client.query(text, params)

const expectViolation = async (
	action: () => Promise<unknown>,
	code: string,
	constraint?: string,
) => {
	let caught: unknown

	try {
		await action()
	} catch (error) {
		caught = error
	}

	if (caught === undefined) expect.fail('the database accepted a row it should have rejected')

	if (!(caught instanceof pg.DatabaseError)) throw caught

	expect(caught.code, caught.message).toBe(code)

	if (constraint) expect(caught.constraint).toBe(constraint)
}

const roleId = async (name: string): Promise<string> => {
	const result = await run('SELECT id FROM roles WHERE name = $1', [name])

	return result.rows[0].id
}

const createUser = async (role = 'customer') =>
	insert('users', {
		email: `user${next()}@example.com`,
		password_hash: 'hash',
		role_id: await roleId(role),
	})

const createCustomer = async () => {
	const userId = await createUser()
	const customerId = await insert('customers', { user_id: userId, name: 'Test Customer' })

	return { userId, customerId }
}

const createBranch = () => insert('branches', { code: `B${next()}`, name: 'Branch' })

const createInvoice = async (customerId: string, branchId: string, overrides: Row = {}) => {
	const row = {
		number: `INV-${next()}`,
		customer_id: customerId,
		branch_id: branchId,
		currency: 'INR',
		total_minor: 10000,
		...overrides,
	}
	const id = await insert('invoices', row)

	return {
		id,
		customerId,
		branchId,
		currency: String(row.currency),
		total: Number(row.total_minor),
	}
}

const createPayment = async (invoice: Invoice, overrides: Row = {}): Promise<Payment> => {
	const row = {
		customer_id: invoice.customerId,
		invoice_id: invoice.id,
		branch_id: invoice.branchId,
		amount_minor: invoice.total,
		currency: invoice.currency,
		...overrides,
	}
	const id = await insert('payments', row)

	return { id, invoice, amount: Number(row.amount_minor), currency: String(row.currency) }
}

const createAttempt = async (payment: Payment, overrides: Row = {}): Promise<Attempt> => {
	const row = {
		payment_id: payment.id,
		attempt_number: 1,
		gateway: 'stripe',
		status: 'failed',
		amount_minor: payment.amount,
		currency: payment.currency,
		routing_snapshot: {},
		...overrides,
	}
	const id = await insert('payment_attempts', row)

	return {
		id,
		payment,
		gateway: String(row.gateway),
		amount: Number(row.amount_minor),
		currency: String(row.currency),
	}
}

/**
 * The allocation of a payment, made when it has none yet. A refund that reverses allocation must name it (spec 0002,
 * AC-13), so the refund builder looks it up the way the refund service will: by payment and invoice.
 */
const allocationFor = async (payment: Payment): Promise<string> => {
	const found = await run('SELECT id FROM allocations WHERE payment_id = $1 AND invoice_id = $2', [
		payment.id,
		payment.invoice.id,
	])

	return found.rows[0]?.id ?? createAllocation(payment)
}

const createRefund = async (attempt: Attempt, requestedById: string, overrides: Row = {}) => {
	const row: Row = {
		payment_id: attempt.payment.id,
		attempt_id: attempt.id,
		invoice_id: attempt.payment.invoice.id,
		gateway: attempt.gateway,
		amount_minor: 1000,
		currency: attempt.currency,
		reason: 'customer_request',
		allocation_reversed_minor: 1000,
		excess_portion_minor: 0,
		requested_by_id: requestedById,
		...overrides,
	}

	// Pass `allocation_id` yourself (even as null) to test a refund that names the wrong allocation or none.
	if (!('allocation_id' in overrides) && Number(row.allocation_reversed_minor) > 0) {
		row.allocation_id = await allocationFor(attempt.payment)
	}

	return insert('refunds', row)
}

const createAllocation = (payment: Payment, overrides: Row = {}) =>
	insert('allocations', {
		payment_id: payment.id,
		invoice_id: payment.invoice.id,
		currency: payment.currency,
		amount_minor: payment.amount,
		...overrides,
	})

const createEvent = (overrides: Row = {}) =>
	insert('payment_events', {
		gateway: 'stripe',
		dedupe_key: `evt_${next()}`,
		event_type: 'payment.succeeded',
		payload: {},
		...overrides,
	})

/** One customer, branch, 10000 INR invoice, one live payment and one in flight attempt, ready to build on. */
const buildWorld = async (): Promise<World> => {
	const { userId, customerId } = await createCustomer()
	const branchId = await createBranch()
	const adminId = await createUser('admin')
	const invoice = await createInvoice(customerId, branchId)
	const payment = await createPayment(invoice, { status: 'pending' })
	const attempt = await createAttempt(payment, { status: 'created' })

	return { userId, customerId, branchId, adminId, invoice, payment, attempt }
}

/** A second invoice and payment for the same customer, so a row can point at "another payment". */
const buildOtherPayment = async (world: World) => {
	const invoice = await createInvoice(world.customerId, world.branchId)
	const payment = await createPayment(invoice, { status: 'paid' })
	const attempt = await createAttempt(payment, { status: 'failed' })

	return { invoice, payment, attempt }
}

beforeAll(async () => {
	app = await createApp()
	db = app.get(DatabaseService)
	client = new pg.Client({ connectionString: databaseUrl() })
	await client.connect()
})

afterAll(async () => {
	await client.end()
	await app.close()
})

beforeEach(async () => {
	await resetDatabase(db)
})

describe('migrations and reference data (AC-1, AC-10)', () => {
	it('applied the four migrations in order, none failed or rolled back', async () => {
		const result = await run(
			`SELECT migration_name, finished_at, rolled_back_at FROM _prisma_migrations
			 WHERE migration_name ~ '_(identity|billing|payments|operations)$' ORDER BY migration_name`,
		)

		expect(result.rows.map(row => String(row.migration_name).replace(/^\d+_/, ''))).toEqual([
			'identity',
			'billing',
			'payments',
			'operations',
		])

		for (const row of result.rows) {
			expect(row.finished_at, row.migration_name).not.toBeNull()
			expect(row.rolled_back_at, row.migration_name).toBeNull()
		}
	})

	it('applies every migration to an empty database and finds no drift from the schema files', {
		timeout: 120_000,
	}, async () => {
		const admin = new URL(databaseUrl())

		admin.pathname = '/postgres'

		const adminClient = new pg.Client({ connectionString: admin.toString() })
		const name = `app_test_empty_${randomUUID().replaceAll('-', '').slice(0, 12)}`

		await adminClient.connect()
		await adminClient.query(`CREATE DATABASE "${name}"`)

		try {
			const emptyUrl = new URL(databaseUrl())

			emptyUrl.pathname = `/${name}`

			const env = { ...process.env, DATABASE_URL: emptyUrl.toString() }
			const prisma = './node_modules/.bin/prisma'
			const deploy = spawnSync(prisma, ['migrate', 'deploy'], { env, encoding: 'utf8' })

			expect(deploy.status, `${deploy.stdout}${deploy.stderr}`).toBe(0)

			// Exit code 0 means the migrated database and the schema files describe the same thing. 2 means a difference
			// (a partial index, a column or a key that a migration and the schema files disagree about).
			const diff = spawnSync(
				prisma,
				[
					'migrate',
					'diff',
					'--from-config-datasource',
					'--to-schema',
					'prisma',
					'--script',
					'--exit-code',
				],
				{ env, encoding: 'utf8' },
			)

			expect(diff.status, `schema drift:\n${diff.stdout}${diff.stderr}`).toBe(0)
		} finally {
			await adminClient.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`)
			await adminClient.end()
		}
	})

	const snapshot = async () => {
		const result = await run(
			`SELECT 'role' AS kind, id::text, name AS value, updated_at::text FROM roles
			 UNION ALL SELECT 'config', id::text, gateway::text || ':' || enabled::text || ':' || weight::text, updated_at::text FROM gateway_configs
			 UNION ALL SELECT 'health', id::text, gateway::text || ':' || status::text, updated_at::text FROM gateway_health
			 ORDER BY 1, 3`,
		)

		return result.rows
	}

	it('seeds the three roles, the three gateway configs and the three healthy gateways', async () => {
		const rows = await snapshot()

		expect(rows.filter(row => row.kind === 'role').map(row => row.value)).toEqual([
			'admin',
			'customer',
			'staff',
		])
		expect(rows.filter(row => row.kind === 'config').map(row => row.value)).toEqual([
			'cashfree:false:0',
			'razorpay:false:0',
			'stripe:true:100',
		])
		expect(rows.filter(row => row.kind === 'health').map(row => row.value)).toEqual([
			'cashfree:healthy',
			'razorpay:healthy',
			'stripe:healthy',
		])
	})

	it('changes nothing when the seed runs again', async () => {
		const before = await snapshot()

		await seedReferenceData(db)
		await seedReferenceData(db)

		expect(await snapshot()).toEqual(before)
	})

	it('leaves a weight an admin changed alone when the seed runs again', async () => {
		await run(`UPDATE gateway_configs SET weight = 60 WHERE gateway = 'stripe'`)
		await seedReferenceData(db)

		const result = await run(`SELECT weight FROM gateway_configs WHERE gateway = 'stripe'`)

		expect(result.rows[0].weight).toBe(60)
	})
})

describe('one allocation per payment and invoice (AC-2)', () => {
	it('rejects a second allocation for the same payment and invoice', async () => {
		const world = await buildWorld()

		await createAllocation(world.payment)
		await expectViolation(
			() => createAllocation(world.payment),
			UNIQUE,
			'allocation_payment_id_invoice_id_unique',
		)
	})
})

describe('invoice counters (AC-3)', () => {
	it('rejects allocating more than the invoice total', async () => {
		const { invoice } = await buildWorld()

		await expectViolation(
			() =>
				run('UPDATE invoices SET allocated_minor = $1 WHERE id = $2', [
					invoice.total + 1,
					invoice.id,
				]),
			CHECK,
			'invoices_allocated_credited_within_total_check',
		)
	})

	it('rejects allocated and credited that together pass the total', async () => {
		const { invoice } = await buildWorld()

		await run('UPDATE invoices SET allocated_minor = 6000 WHERE id = $1', [invoice.id])
		await expectViolation(
			() => run('UPDATE invoices SET credited_minor = 5000 WHERE id = $1', [invoice.id]),
			CHECK,
			'invoices_allocated_credited_within_total_check',
		)
	})

	it('accepts allocated and credited that add up to exactly the total', async () => {
		const { invoice } = await buildWorld()

		await run('UPDATE invoices SET allocated_minor = 6000, credited_minor = 4000 WHERE id = $1', [
			invoice.id,
		])
	})

	it('rejects a negative allocated counter', async () => {
		const { invoice } = await buildWorld()

		await expectViolation(
			() => run('UPDATE invoices SET allocated_minor = -1 WHERE id = $1', [invoice.id]),
			CHECK,
			'invoices_allocated_minor_check',
		)
	})

	it('rejects a negative credited counter', async () => {
		const { invoice } = await buildWorld()

		await expectViolation(
			() => run('UPDATE invoices SET credited_minor = -1 WHERE id = $1', [invoice.id]),
			CHECK,
			'invoices_credited_minor_check',
		)
	})
})

describe('duplicates are stored once (AC-4)', () => {
	it('rejects a duplicate webhook event for the same gateway', async () => {
		await createEvent({ dedupe_key: 'evt_same' })
		await expectViolation(
			() => createEvent({ dedupe_key: 'evt_same' }),
			UNIQUE,
			'payment_event_gateway_dedupe_key_unique',
		)
	})

	it('accepts the same dedupe key from a different gateway', async () => {
		await createEvent({ dedupe_key: 'evt_same', gateway: 'stripe' })
		await createEvent({ dedupe_key: 'evt_same', gateway: 'razorpay' })
	})

	it('rejects a duplicate idempotency key for the same user and scope', async () => {
		const userId = await createUser()
		const key = {
			user_id: userId,
			scope: 'payments.create',
			key: 'key-1',
			request_hash: 'h',
			expires_at: new Date(Date.now() + 60_000),
		}

		await insert('idempotency_keys', key)
		await expectViolation(
			() => insert('idempotency_keys', { ...key, request_hash: 'other' }),
			UNIQUE,
			'idempotency_key_user_id_scope_key_unique',
		)
	})

	it('rejects a duplicate provider reference on the same gateway', async () => {
		const { payment } = await buildWorld()

		await createAttempt(payment, { attempt_number: 2, provider_reference: 'pi_1' })
		await expectViolation(
			() => createAttempt(payment, { attempt_number: 3, provider_reference: 'pi_1' }),
			UNIQUE,
			'payment_attempt_gateway_provider_reference_unique',
		)
	})

	it('rejects a duplicate attempt number for the same payment', async () => {
		const { payment } = await buildWorld()

		await createAttempt(payment, { attempt_number: 2 })
		await expectViolation(
			() => createAttempt(payment, { attempt_number: 2 }),
			UNIQUE,
			'payment_attempt_payment_id_attempt_number_unique',
		)
	})

	it('rejects a second credit note for the same refund', async () => {
		const world = await buildWorld()
		const refundId = await createRefund(world.attempt, world.adminId, { status: 'succeeded' })
		const note = {
			invoice_id: world.invoice.id,
			refund_id: refundId,
			currency: 'INR',
			amount_minor: 1000,
		}

		await insert('credit_notes', note)
		await expectViolation(
			() => insert('credit_notes', note),
			UNIQUE,
			'credit_note_refund_id_unique',
		)
	})

	it('rejects a duplicate provider refund id on the same gateway', async () => {
		const world = await buildWorld()

		await createRefund(world.attempt, world.adminId, { provider_refund_id: 're_1' })
		await expectViolation(
			() => createRefund(world.attempt, world.adminId, { provider_refund_id: 're_1' }),
			UNIQUE,
			'refund_gateway_provider_refund_id_unique',
		)
	})
})

describe('live payments and in flight attempts (AC-5)', () => {
	it('rejects a second pending payment for one invoice', async () => {
		const { invoice } = await buildWorld()

		await expectViolation(
			() => createPayment(invoice, { status: 'pending' }),
			UNIQUE,
			'payment_invoice_id_live_unique',
		)
	})

	it('rejects a pending payment beside a failed one', async () => {
		const { invoice, payment } = await buildWorld()

		await run(`UPDATE payments SET status = 'failed' WHERE id = $1`, [payment.id])
		await expectViolation(
			() => createPayment(invoice, { status: 'pending' }),
			UNIQUE,
			'payment_invoice_id_live_unique',
		)
	})

	it('accepts a pending payment beside a paid one, and beside a cancelled one', async () => {
		const { invoice, payment } = await buildWorld()

		await run(`UPDATE payments SET status = 'paid' WHERE id = $1`, [payment.id])
		await createPayment(invoice, { status: 'cancelled' })
		await createPayment(invoice, { status: 'pending' })
	})

	it('rejects a second in flight attempt beside a pending one, and beside a created one', async () => {
		const { payment, attempt } = await buildWorld()

		// The world already holds a `created` attempt.
		await expectViolation(
			() => createAttempt(payment, { attempt_number: 2, status: 'created' }),
			UNIQUE,
			'payment_attempt_payment_id_in_flight_unique',
		)

		await run(`UPDATE payment_attempts SET status = 'pending' WHERE id = $1`, [attempt.id])
		await expectViolation(
			() => createAttempt(payment, { attempt_number: 2, status: 'created' }),
			UNIQUE,
			'payment_attempt_payment_id_in_flight_unique',
		)
	})

	it('accepts a new in flight attempt once the old one has settled', async () => {
		const { payment, attempt } = await buildWorld()

		await run(`UPDATE payment_attempts SET status = 'failed' WHERE id = $1`, [attempt.id])
		await createAttempt(payment, { attempt_number: 2, status: 'created' })
	})
})

describe('composite foreign keys reject a mismatch (AC-6)', () => {
	const PAYMENT_KEY = 'payments_invoice_id_customer_id_branch_id_currency_fkey'
	const REFUND_ATTEMPT_KEY = 'refunds_attempt_id_payment_id_gateway_currency_fkey'
	const CREDIT_NOTE_KEY = 'credit_notes_refund_id_invoice_id_currency_amount_minor_fkey'

	it('rejects a payment for another customer than its invoice', async () => {
		const world = await buildWorld()
		const other = await createCustomer()

		await expectViolation(
			() => createPayment(world.invoice, { status: 'paid', customer_id: other.customerId }),
			FOREIGN_KEY,
			PAYMENT_KEY,
		)
	})

	it('rejects a payment in another branch than its invoice', async () => {
		const world = await buildWorld()
		const otherBranch = await createBranch()

		await expectViolation(
			() => createPayment(world.invoice, { status: 'paid', branch_id: otherBranch }),
			FOREIGN_KEY,
			PAYMENT_KEY,
		)
	})

	it('rejects a payment in another currency than its invoice', async () => {
		const world = await buildWorld()

		await expectViolation(
			() => createPayment(world.invoice, { status: 'paid', currency: 'USD' }),
			FOREIGN_KEY,
			PAYMENT_KEY,
		)
	})

	it('rejects an attempt with another amount than its payment', async () => {
		const { payment } = await buildWorld()

		await expectViolation(
			() => createAttempt(payment, { attempt_number: 2, amount_minor: payment.amount - 1 }),
			FOREIGN_KEY,
			'payment_attempts_payment_id_amount_minor_currency_fkey',
		)
	})

	it('rejects an attempt in another currency than its payment', async () => {
		const { payment } = await buildWorld()

		await expectViolation(
			() => createAttempt(payment, { attempt_number: 2, currency: 'USD' }),
			FOREIGN_KEY,
			'payment_attempts_payment_id_amount_minor_currency_fkey',
		)
	})

	it('rejects an allocation for another invoice than its payment', async () => {
		const world = await buildWorld()
		const other = await createInvoice(world.customerId, world.branchId)

		await expectViolation(
			() => createAllocation(world.payment, { invoice_id: other.id }),
			FOREIGN_KEY,
			'allocations_payment_id_invoice_id_currency_fkey',
		)
	})

	it('rejects an allocation in another currency than its payment', async () => {
		const world = await buildWorld()

		await expectViolation(
			() => createAllocation(world.payment, { currency: 'USD' }),
			FOREIGN_KEY,
			'allocations_payment_id_invoice_id_currency_fkey',
		)
	})

	it('rejects a refund whose attempt belongs to another payment', async () => {
		const world = await buildWorld()
		const other = await buildOtherPayment(world)

		await expectViolation(
			() => createRefund(world.attempt, world.adminId, { attempt_id: other.attempt.id }),
			FOREIGN_KEY,
			REFUND_ATTEMPT_KEY,
		)
	})

	it('rejects a refund on another gateway than its attempt', async () => {
		const world = await buildWorld()

		await expectViolation(
			() => createRefund(world.attempt, world.adminId, { gateway: 'razorpay' }),
			FOREIGN_KEY,
			REFUND_ATTEMPT_KEY,
		)
	})

	it('rejects a refund in another currency than its attempt', async () => {
		const world = await buildWorld()

		await expectViolation(
			() => createRefund(world.attempt, world.adminId, { currency: 'USD' }),
			FOREIGN_KEY,
			REFUND_ATTEMPT_KEY,
		)
	})

	it('rejects a refund for another invoice than its payment', async () => {
		const world = await buildWorld()
		const other = await createInvoice(world.customerId, world.branchId)

		await expectViolation(
			// An excess refund names no allocation, so only the payment to invoice key can refuse it.
			() =>
				createRefund(world.attempt, world.adminId, {
					invoice_id: other.id,
					reason: 'excess_collection',
					allocation_reversed_minor: 0,
					excess_portion_minor: 1000,
				}),
			FOREIGN_KEY,
			'refunds_payment_id_invoice_id_fkey',
		)
	})

	it('rejects a credit note with another amount than the amount its refund reversed', async () => {
		const world = await buildWorld()
		const refundId = await createRefund(world.attempt, world.adminId, { status: 'succeeded' })

		await expectViolation(
			() =>
				insert('credit_notes', {
					invoice_id: world.invoice.id,
					refund_id: refundId,
					currency: 'INR',
					amount_minor: 999,
				}),
			FOREIGN_KEY,
			CREDIT_NOTE_KEY,
		)
	})

	it('rejects a credit note for another invoice or currency than its refund', async () => {
		const world = await buildWorld()
		const other = await createInvoice(world.customerId, world.branchId)
		const refundId = await createRefund(world.attempt, world.adminId, { status: 'succeeded' })

		await expectViolation(
			() =>
				insert('credit_notes', {
					invoice_id: other.id,
					refund_id: refundId,
					currency: 'INR',
					amount_minor: 1000,
				}),
			FOREIGN_KEY,
			CREDIT_NOTE_KEY,
		)
		await expectViolation(
			() =>
				insert('credit_notes', {
					invoice_id: world.invoice.id,
					refund_id: refundId,
					currency: 'USD',
					amount_minor: 1000,
				}),
			FOREIGN_KEY,
			CREDIT_NOTE_KEY,
		)
	})

	it('rejects an invoice whose service reference belongs to another customer', async () => {
		const world = await buildWorld()
		const other = await createCustomer()
		const serviceReferenceId = await insert('service_references', {
			customer_id: other.customerId,
			code: 'S1',
			label: 'Meter',
		})

		await expectViolation(
			() =>
				createInvoice(world.customerId, world.branchId, {
					service_reference_id: serviceReferenceId,
				}),
			FOREIGN_KEY,
			'invoices_service_reference_id_customer_id_fkey',
		)
	})

	it('accepts an invoice with no service reference, and with its own customer service reference', async () => {
		const world = await buildWorld()
		const serviceReferenceId = await insert('service_references', {
			customer_id: world.customerId,
			code: 'S1',
			label: 'Meter',
		})

		await createInvoice(world.customerId, world.branchId, { service_reference_id: null })
		await createInvoice(world.customerId, world.branchId, {
			service_reference_id: serviceReferenceId,
		})
	})

	it('rejects a webhook event whose attempt belongs to another payment', async () => {
		const world = await buildWorld()
		const other = await buildOtherPayment(world)

		await expectViolation(
			() => createEvent({ payment_id: world.payment.id, attempt_id: other.attempt.id }),
			FOREIGN_KEY,
			'payment_events_attempt_id_payment_id_fkey',
		)
	})

	it('accepts a webhook event that matches its attempt and payment, and one not matched yet', async () => {
		const world = await buildWorld()

		await createEvent({ payment_id: world.payment.id, attempt_id: world.attempt.id })
		await createEvent()
	})
})

describe('row level CHECKs (AC-7)', () => {
	type Violation = { name: string; constraint: string; action: (world: World) => Promise<unknown> }

	const rowChecks: Violation[] = [
		{
			name: 'users: an email that is not lower case',
			constraint: 'users_email_lowercase_check',
			action: async () =>
				insert('users', {
					email: 'Mixed@Example.com',
					password_hash: 'h',
					role_id: await roleId('customer'),
				}),
		},
		{
			name: 'customers: a billing country that is not two capital letters',
			constraint: 'customers_billing_country_check',
			action: async () => {
				const userId = await createUser()

				return insert('customers', { user_id: userId, name: 'C', billing_country: 'in' })
			},
		},
		{
			name: 'invoices: a total of 0',
			constraint: 'invoices_total_minor_check',
			action: world => createInvoice(world.customerId, world.branchId, { total_minor: 0 }),
		},
		{
			name: 'invoice items: a quantity of 0',
			constraint: 'invoice_items_quantity_check',
			action: world =>
				insert('invoice_items', {
					invoice_id: world.invoice.id,
					description: 'x',
					quantity: 0,
					unit_amount_minor: 100,
					amount_minor: 0,
				}),
		},
		{
			name: 'invoice items: a negative unit amount',
			constraint: 'invoice_items_unit_amount_minor_check',
			action: world =>
				insert('invoice_items', {
					invoice_id: world.invoice.id,
					description: 'x',
					quantity: 1,
					unit_amount_minor: -1,
					amount_minor: -1,
				}),
		},
		{
			name: 'invoice items: an amount that is not quantity times unit amount',
			constraint: 'invoice_items_amount_minor_check',
			action: world =>
				insert('invoice_items', {
					invoice_id: world.invoice.id,
					description: 'x',
					quantity: 2,
					unit_amount_minor: 500,
					amount_minor: 999,
				}),
		},
		{
			name: 'payments: an amount of 0',
			constraint: 'payments_amount_minor_check',
			action: world => createPayment(world.invoice, { status: 'paid', amount_minor: 0 }),
		},
		{
			name: 'payments: a negative collected counter',
			constraint: 'payments_collected_minor_check',
			action: world => createPayment(world.invoice, { status: 'paid', collected_minor: -1 }),
		},
		{
			name: 'payments: a negative excess counter',
			constraint: 'payments_excess_minor_check',
			action: world => createPayment(world.invoice, { status: 'paid', excess_minor: -1 }),
		},
		{
			name: 'payments: a negative refunded counter',
			constraint: 'payments_refunded_minor_check',
			action: world => createPayment(world.invoice, { status: 'paid', refunded_minor: -1 }),
		},
		{
			name: 'payments: refunded more than collected',
			constraint: 'payments_refunded_within_collected_check',
			action: world =>
				createPayment(world.invoice, { status: 'paid', collected_minor: 0, refunded_minor: 1 }),
		},
		{
			name: 'payments: excess more than collected',
			constraint: 'payments_excess_within_collected_check',
			action: world =>
				createPayment(world.invoice, { status: 'paid', collected_minor: 0, excess_minor: 1 }),
		},
		{
			name: 'attempts: an attempt number below 1',
			constraint: 'payment_attempts_attempt_number_check',
			action: world => createAttempt(world.payment, { attempt_number: 0 }),
		},
		{
			name: 'attempts: an amount of 0',
			constraint: 'payment_attempts_amount_minor_check',
			action: world => createAttempt(world.payment, { attempt_number: 2, amount_minor: 0 }),
		},
		{
			name: 'attempts: a negative refunded counter',
			constraint: 'payment_attempts_refunded_minor_check',
			action: world => createAttempt(world.payment, { attempt_number: 2, refunded_minor: -1 }),
		},
		{
			name: 'attempts: refunded more than the attempt amount',
			constraint: 'payment_attempts_refunded_within_amount_check',
			action: world =>
				createAttempt(world.payment, {
					attempt_number: 2,
					status: 'succeeded',
					refunded_minor: world.payment.amount + 1,
				}),
		},
		{
			name: 'events: an attempt without its payment',
			constraint: 'payment_events_attempt_needs_payment_check',
			action: world => createEvent({ attempt_id: world.attempt.id }),
		},
		{
			name: 'allocations: an amount of 0',
			constraint: 'allocations_amount_minor_check',
			action: world => createAllocation(world.payment, { amount_minor: 0 }),
		},
		{
			name: 'allocations: a negative reversed counter',
			constraint: 'allocations_reversed_minor_check',
			action: world => createAllocation(world.payment, { amount_minor: 100, reversed_minor: -1 }),
		},
		{
			name: 'allocations: reversed more than the allocation',
			constraint: 'allocations_reversed_within_amount_check',
			action: world => createAllocation(world.payment, { amount_minor: 100, reversed_minor: 101 }),
		},
		{
			name: 'refunds: an amount of 0',
			constraint: 'refunds_amount_minor_check',
			action: world =>
				createRefund(world.attempt, world.adminId, {
					amount_minor: 0,
					allocation_reversed_minor: 0,
					excess_portion_minor: 0,
				}),
		},
		{
			name: 'refunds: a negative allocation part',
			constraint: 'refunds_allocation_reversed_minor_check',
			action: world =>
				createRefund(world.attempt, world.adminId, {
					amount_minor: 1000,
					allocation_reversed_minor: -1,
					excess_portion_minor: 1001,
				}),
		},
		{
			name: 'refunds: a negative excess part',
			constraint: 'refunds_excess_portion_minor_check',
			action: world =>
				createRefund(world.attempt, world.adminId, {
					amount_minor: 1000,
					allocation_reversed_minor: 1001,
					excess_portion_minor: -1,
				}),
		},
		{
			name: 'refunds: reason excess_collection with no excess part',
			constraint: 'refunds_excess_reason_check',
			action: world => createRefund(world.attempt, world.adminId, { reason: 'excess_collection' }),
		},
		{
			name: 'refunds: an excess part with another reason',
			constraint: 'refunds_excess_reason_check',
			action: world =>
				createRefund(world.attempt, world.adminId, {
					allocation_reversed_minor: 0,
					excess_portion_minor: 1000,
				}),
		},
		{
			name: 'refunds: both parts used at once',
			constraint: 'refunds_one_part_only_check',
			action: world =>
				createRefund(world.attempt, world.adminId, {
					reason: 'excess_collection',
					allocation_reversed_minor: 500,
					excess_portion_minor: 500,
				}),
		},
		{
			name: 'refunds: parts that do not add up to the amount',
			constraint: 'refunds_split_adds_up_check',
			action: world =>
				createRefund(world.attempt, world.adminId, { allocation_reversed_minor: 400 }),
		},
		{
			name: 'refunds: reversing allocation with no allocation named',
			constraint: 'refunds_allocation_link_check',
			action: world => createRefund(world.attempt, world.adminId, { allocation_id: null }),
		},
		{
			name: 'refunds: naming an allocation without reversing any of it',
			constraint: 'refunds_allocation_link_check',
			action: async world =>
				createRefund(world.attempt, world.adminId, {
					reason: 'excess_collection',
					allocation_reversed_minor: 0,
					excess_portion_minor: 1000,
					allocation_id: await allocationFor(world.payment),
				}),
		},
		{
			name: 'attempts: a refund counter on an attempt that is not succeeded',
			constraint: 'payment_attempts_refunded_needs_succeeded_check',
			action: world =>
				createAttempt(world.payment, { attempt_number: 2, status: 'failed', refunded_minor: 1 }),
		},
		{
			name: 'credit notes: an amount of 0',
			constraint: 'credit_notes_amount_minor_check',
			action: async world => {
				const refundId = await createRefund(world.attempt, world.adminId, { status: 'succeeded' })

				return insert('credit_notes', {
					invoice_id: world.invoice.id,
					refund_id: refundId,
					currency: 'INR',
					amount_minor: 0,
				})
			},
		},
		{
			name: 'gateway configs: a weight above 100',
			constraint: 'gateway_configs_weight_check',
			action: () => run(`UPDATE gateway_configs SET weight = 101 WHERE gateway = 'razorpay'`),
		},
		{
			name: 'gateway configs: a negative weight',
			constraint: 'gateway_configs_weight_check',
			action: () => run(`UPDATE gateway_configs SET weight = -1 WHERE gateway = 'razorpay'`),
		},
		{
			name: 'gateway configs: an enabled gateway with weight 0',
			constraint: 'gateway_configs_enabled_needs_weight_check',
			action: () => run(`UPDATE gateway_configs SET enabled = true WHERE gateway = 'razorpay'`),
		},
	]

	it.each(rowChecks)('rejects $name', async ({ constraint, action }) => {
		const world = await buildWorld()

		await expectViolation(() => action(world), CHECK, constraint)
	})

	it('covers every CHECK constraint in the schema', async () => {
		const result = await run(
			`SELECT conname FROM pg_constraint
			 WHERE contype = 'c' AND connamespace = 'public'::regnamespace AND conrelid::regclass::text NOT LIKE '\\_%'`,
		)
		const covered = new Set([
			...rowChecks.map(check => check.constraint),
			// The two invoice counter CHECKs below are proven in the AC-3 tests.
			'invoices_allocated_minor_check',
			'invoices_credited_minor_check',
			'invoices_allocated_credited_within_total_check',
			// The installation job CHECKs are proven in test/installationSchema.e2e-spec.ts.
			'installation_jobs_version_positive',
			'installation_jobs_completed_has_time',
			'installation_jobs_cancelled_has_reason',
			'installation_jobs_assigned_has_engineer',
			'job_submissions_base_version_positive',
			'job_submissions_review_has_reason',
			'job_submissions_resolved_together',
			'job_materials_quantity_positive',
			'job_materials_device_has_serial',
			'job_evidence_sha256_hex',
		])
		const missing = result.rows.map(row => String(row.conname)).filter(name => !covered.has(name))

		expect(missing).toEqual([])
	})
})

describe('relationship rules (AC-8)', () => {
	it('rejects a second customer for one user', async () => {
		const { userId } = await buildWorld()

		await expectViolation(
			() => insert('customers', { user_id: userId, name: 'Again' }),
			UNIQUE,
			'customer_user_id_unique',
		)
	})

	it('rejects a second live token of the same type for one user, and accepts it once the first is used', async () => {
		const { userId } = await buildWorld()
		const token = (type: string) => ({
			user_id: userId,
			type,
			token_hash: `hash-${next()}`,
			expires_at: new Date(Date.now() + 60_000),
		})

		const first = await insert('user_tokens', token('email_verification'))

		await expectViolation(
			() => insert('user_tokens', token('email_verification')),
			UNIQUE,
			'user_token_live_unique',
		)

		// A different type is a different token, and a used token no longer counts as live.
		await insert('user_tokens', token('password_reset'))
		await run('UPDATE user_tokens SET used_at = now() WHERE id = $1', [first])
		await insert('user_tokens', token('email_verification'))
	})

	it('rejects a second gateway health row, and a second gateway config, for one gateway', async () => {
		await expectViolation(
			() => insert('gateway_health', { gateway: 'stripe' }),
			UNIQUE,
			'gateway_health_gateway_unique',
		)
		await expectViolation(
			() => insert('gateway_configs', { gateway: 'stripe', enabled: false, weight: 0 }),
			UNIQUE,
			'gateway_config_gateway_unique',
		)
	})
})

describe('column types (AC-9)', () => {
	it('stores every money column as a bigint, with a currency on the same row', async () => {
		const result = await run(
			`SELECT table_name, column_name, data_type FROM information_schema.columns
			 WHERE table_schema = 'public' AND column_name LIKE '%\\_minor' ORDER BY 1, 2`,
		)

		expect(result.rows.length).toBeGreaterThan(0)
		expect(result.rows.filter(row => row.data_type !== 'bigint')).toEqual([])

		const tables = [...new Set(result.rows.map(row => String(row.table_name)))]
		const withCurrency = await run(
			`SELECT table_name FROM information_schema.columns
			 WHERE table_schema = 'public' AND column_name = 'currency' AND table_name = ANY($1)`,
			[tables],
		)
		const have = new Set(withCurrency.rows.map(row => String(row.table_name)))

		// Invoice items inherit the invoice's currency, so they are the one table with money and no currency column.
		expect(tables.filter(table => !have.has(table))).toEqual(['invoice_items'])
	})

	it('limits a currency column to the Currency enum', async () => {
		const result = await run(
			`SELECT table_name, udt_name FROM information_schema.columns
			 WHERE table_schema = 'public' AND column_name = 'currency'`,
		)

		expect(result.rows.length).toBeGreaterThan(0)
		expect(result.rows.filter(row => row.udt_name !== 'Currency')).toEqual([])

		const labels = await run(`SELECT unnest(enum_range(NULL::"Currency"))::text AS label`)

		expect(labels.rows.map(row => row.label)).toEqual(['INR', 'USD'])
	})

	it('stores every timestamp as timestamptz with millisecond precision', async () => {
		const result = await run(
			`SELECT table_name, column_name, data_type, datetime_precision FROM information_schema.columns
			 WHERE table_schema = 'public' AND data_type LIKE 'timestamp%' AND table_name <> '_prisma_migrations'`,
		)

		expect(result.rows.length).toBeGreaterThan(0)
		expect(
			result.rows.filter(
				row => row.data_type !== 'timestamp with time zone' || row.datetime_precision !== 3,
			),
		).toEqual([])
		expect(
			result.rows.some(row => row.table_name === 'audit_logs' && row.column_name === 'created_at'),
		).toBe(true)
	})

	it('gives every status column a default, and makes it a Postgres enum', async () => {
		const result = await run(
			`SELECT table_name, data_type, column_default FROM information_schema.columns
			 WHERE table_schema = 'public' AND column_name = 'status'`,
		)

		// invoices, payments, payment_attempts, refunds, outbox_events, idempotency_keys, gateway_health, users,
		// installation_jobs
		expect(result.rows.length).toBe(9)
		expect(
			result.rows.filter(row => row.data_type !== 'USER-DEFINED' || row.column_default === null),
		).toEqual([])
	})
})

describe('foreign keys restrict deletes and key changes (AC-11)', () => {
	it('declares every foreign key ON DELETE RESTRICT and ON UPDATE RESTRICT', async () => {
		const result = await run(
			`SELECT conrelid::regclass::text AS table_name, conname, confdeltype::text AS on_delete, confupdtype::text AS on_update
			 FROM pg_constraint WHERE contype = 'f' AND connamespace = 'public'::regnamespace`,
		)

		expect(result.rows.length).toBeGreaterThan(25)
		expect(result.rows.filter(row => row.on_delete !== 'r' || row.on_update !== 'r')).toEqual([])
	})

	it('rejects deleting a customer, invoice, payment or branch that other rows reference', async () => {
		const world = await buildWorld()

		await expectViolation(
			() => run('DELETE FROM customers WHERE id = $1', [world.customerId]),
			FOREIGN_KEY,
		)
		await expectViolation(
			() => run('DELETE FROM invoices WHERE id = $1', [world.invoice.id]),
			FOREIGN_KEY,
		)
		await expectViolation(
			() => run('DELETE FROM payments WHERE id = $1', [world.payment.id]),
			FOREIGN_KEY,
		)
		await expectViolation(
			() => run('DELETE FROM branches WHERE id = $1', [world.branchId]),
			FOREIGN_KEY,
		)
	})

	it('rejects changing a key that other rows reference', async () => {
		const world = await buildWorld()

		await expectViolation(
			() => run('UPDATE branches SET id = $1 WHERE id = $2', [randomUUID(), world.branchId]),
			FOREIGN_KEY,
		)
		await expectViolation(
			() => run('UPDATE invoices SET id = $1 WHERE id = $2', [randomUUID(), world.invoice.id]),
			FOREIGN_KEY,
		)
	})
})

describe('stored counters equal their formulas (AC-12)', () => {
	/**
	 * Builds the situations the money flow produces, as plain inserts that mirror the lifecycle in the spec:
	 *  - invoice A (10000): payment A1 succeeds twice. The first attempt allocates all 10000, the second (a double
	 *    success) has nothing left to allocate and goes to excess.
	 *  - refund R1 (4000, succeeded) reverses allocation and issues a credit note, R2 (3000, succeeded) refunds the
	 *    excess, R3 (1000, pending) holds a reservation, R4 (500, failed) holds nothing.
	 *  - payment A2 pays invoice A after it is already paid (due 0): the whole amount is excess, no allocation.
	 *  - invoice B (5000) is void when its payment B1 succeeds late: no allocation, the whole amount is excess.
	 */
	const buildLedger = async () => {
		const { customerId } = await createCustomer()
		const branchId = await createBranch()
		const adminId = await createUser('admin')

		const invoiceA = await createInvoice(customerId, branchId, {
			total_minor: 10000,
			allocated_minor: 6000,
			credited_minor: 4000,
			status: 'paid',
		})
		const invoiceB = await createInvoice(customerId, branchId, {
			total_minor: 5000,
			status: 'void',
		})

		const paymentA1 = await createPayment(invoiceA, {
			status: 'paid',
			collected_minor: 20000,
			excess_minor: 7000,
			refunded_minor: 8000,
		})
		const attemptA1a = await createAttempt(paymentA1, {
			attempt_number: 1,
			status: 'succeeded',
			provider_reference: 'pi_a1a',
			refunded_minor: 5000,
		})
		const attemptA1b = await createAttempt(paymentA1, {
			attempt_number: 2,
			status: 'succeeded',
			provider_reference: 'pi_a1b',
			refunded_minor: 3000,
		})

		await createAllocation(paymentA1, { reversed_minor: 5000 })

		const r1 = await createRefund(attemptA1a, adminId, {
			status: 'succeeded',
			amount_minor: 4000,
			allocation_reversed_minor: 4000,
		})

		await createRefund(attemptA1b, adminId, {
			status: 'succeeded',
			reason: 'excess_collection',
			amount_minor: 3000,
			allocation_reversed_minor: 0,
			excess_portion_minor: 3000,
		})
		await createRefund(attemptA1a, adminId, {
			status: 'pending',
			reason: 'other',
			amount_minor: 1000,
			allocation_reversed_minor: 1000,
		})
		await createRefund(attemptA1a, adminId, {
			status: 'failed',
			amount_minor: 500,
			allocation_reversed_minor: 500,
		})
		await insert('credit_notes', {
			invoice_id: invoiceA.id,
			refund_id: r1,
			currency: 'INR',
			amount_minor: 4000,
		})

		const paymentA2 = await createPayment(invoiceA, {
			status: 'paid',
			collected_minor: 10000,
			excess_minor: 10000,
		})

		await createAttempt(paymentA2, { status: 'succeeded', provider_reference: 'pi_a2a' })

		const paymentB1 = await createPayment(invoiceB, {
			status: 'paid',
			collected_minor: 5000,
			excess_minor: 5000,
		})

		await createAttempt(paymentB1, { status: 'succeeded', provider_reference: 'pi_b1a' })

		return { invoiceA, paymentA1, attemptA1a, paymentB1, adminId, r1 }
	}

	it('passes on valid data: allocate, double success, late success, due 0, refund, pending refund and failed refund', async () => {
		await buildLedger()

		expect(await findCounterDrift(db)).toEqual([])
		await assertCountersConsistent(db)
	})

	it('passes on an empty database', async () => {
		await assertCountersConsistent(db)
	})

	type Drift = {
		name: string
		change: (ids: Awaited<ReturnType<typeof buildLedger>>) => [string, unknown[]]
		flags: string[]
	}

	// Each case moves one counter by 1 (staying inside every row level CHECK) and expects exactly these formulas to fail.
	const drifts: Drift[] = [
		{
			name: 'invoices.allocated_minor',
			change: ids => [
				'UPDATE invoices SET allocated_minor = allocated_minor - 1 WHERE id = $1',
				[ids.invoiceA.id],
			],
			flags: ['invoices.allocated_minor'],
		},
		{
			name: 'invoices.credited_minor',
			change: ids => [
				'UPDATE invoices SET credited_minor = credited_minor - 1 WHERE id = $1',
				[ids.invoiceA.id],
			],
			// Both the refund total and the credit note total no longer match.
			flags: ['invoices.credited_minor (credit notes)', 'invoices.credited_minor (refunds)'],
		},
		{
			name: 'allocations.reversed_minor',
			change: ids => [
				'UPDATE allocations SET reversed_minor = reversed_minor - 1 WHERE payment_id = $1',
				[ids.paymentA1.id],
			],
			flags: ['allocations.reversed_minor'],
		},
		{
			name: 'payments.collected_minor',
			change: ids => [
				'UPDATE payments SET collected_minor = collected_minor + 1 WHERE id = $1',
				[ids.paymentA1.id],
			],
			// The excess formula starts from collected_minor, so it no longer matches either.
			flags: ['payments.collected_minor', 'payments.excess_minor'],
		},
		{
			name: 'payments.refunded_minor',
			change: ids => [
				'UPDATE payments SET refunded_minor = refunded_minor - 1 WHERE id = $1',
				[ids.paymentA1.id],
			],
			flags: ['payments.refunded_minor'],
		},
		{
			name: 'payment_attempts.refunded_minor',
			change: ids => [
				'UPDATE payment_attempts SET refunded_minor = refunded_minor - 1 WHERE id = $1',
				[ids.attemptA1a.id],
			],
			flags: ['payment_attempts.refunded_minor'],
		},
		{
			name: 'a credit note that is missing for a succeeded refund',
			change: ids => ['DELETE FROM credit_notes WHERE refund_id = $1', [ids.r1]],
			// The invoice credited total no longer matches its notes either.
			flags: ['invoices.credited_minor (credit notes)', 'refunds.credit_note'],
		},
		{
			name: 'payments.excess_minor',
			change: ids => [
				'UPDATE payments SET excess_minor = excess_minor + 1 WHERE id = $1',
				[ids.paymentA1.id],
			],
			flags: ['payments.excess_minor'],
		},
	]

	it.each(drifts)('catches a drifted $name', async ({ change, flags }) => {
		const ids = await buildLedger()
		const [sql, params] = change(ids)

		await run(sql, params)

		expect((await findCounterDrift(db)).map(drift => drift.counter)).toEqual(flags)
		await expect(assertCountersConsistent(db)).rejects.toThrow(flags[0])
	})
})

describe('seedReferenceData on a database that already has data (AC-10)', () => {
	it('adds back only what is missing and leaves the rows that exist as they were', async () => {
		const kept = await run(`SELECT id::text, name FROM roles WHERE name <> 'staff' ORDER BY name`)

		await run(
			`DELETE FROM role_permissions WHERE role_id IN (SELECT id FROM roles WHERE name = 'staff')`,
		)
		await run(`DELETE FROM roles WHERE name = 'staff'`)
		await run(`DELETE FROM gateway_health WHERE gateway = 'razorpay'`)
		await seedReferenceData(db)

		const roles = await run(`SELECT id::text, name FROM roles ORDER BY name`)
		const health = await run(
			`SELECT gateway::text, status::text FROM gateway_health ORDER BY gateway`,
		)

		expect(roles.rows.map(row => row.name)).toEqual(['admin', 'customer', 'staff'])
		expect(roles.rows).toEqual(expect.arrayContaining(kept.rows))
		expect(health.rows).toEqual([
			{ gateway: 'cashfree', status: 'healthy' },
			{ gateway: 'razorpay', status: 'healthy' },
			{ gateway: 'stripe', status: 'healthy' },
		])
	})

	it('keeps a gateway an admin switched on or off, and the weight they chose', async () => {
		await run(`UPDATE gateway_configs SET enabled = true, weight = 30 WHERE gateway = 'razorpay'`)
		await run(`UPDATE gateway_configs SET enabled = false, weight = 0 WHERE gateway = 'stripe'`)
		await seedReferenceData(db)

		const result = await run(
			`SELECT gateway::text, enabled, weight FROM gateway_configs ORDER BY gateway`,
		)

		expect(result.rows).toEqual([
			{ gateway: 'cashfree', enabled: false, weight: 0 },
			{ gateway: 'razorpay', enabled: true, weight: 30 },
			{ gateway: 'stripe', enabled: false, weight: 0 },
		])
	})

	it('keeps the health a gateway has recorded', async () => {
		await run(
			`UPDATE gateway_health SET status = 'down', consecutive_failures = 5, last_error_code = 'timeout' WHERE gateway = 'cashfree'`,
		)
		await seedReferenceData(db)

		const result = await run(
			`SELECT status::text, consecutive_failures, last_error_code FROM gateway_health WHERE gateway = 'cashfree'`,
		)

		expect(result.rows).toEqual([
			{ status: 'down', consecutive_failures: 5, last_error_code: 'timeout' },
		])
	})

	it('does not touch users, invoices or payments', async () => {
		await buildWorld()

		const counts = () =>
			run(
				`SELECT (SELECT count(*) FROM users) AS users, (SELECT count(*) FROM invoices) AS invoices,
				        (SELECT count(*) FROM payments) AS payments, (SELECT count(*) FROM payment_attempts) AS attempts`,
			)
		const before = await counts()

		await seedReferenceData(db)

		expect((await counts()).rows).toEqual(before.rows)
	})

	it('is safe when two seeds start at the same moment on an empty database', async () => {
		await run('TRUNCATE roles, gateway_configs, gateway_health CASCADE')

		await Promise.all([seedReferenceData(db), seedReferenceData(db)])

		const counts = await run(
			`SELECT (SELECT count(*) FROM roles) AS roles, (SELECT count(*) FROM gateway_configs) AS configs,
			        (SELECT count(*) FROM gateway_health) AS health`,
		)

		expect(counts.rows).toEqual([{ roles: '3', configs: '3', health: '3' }])
	})

	it('stays safe with six seeds at once, round after round, with no deadlock', {
		timeout: 60_000,
	}, async () => {
		// Each seed writes three tables in one transaction. If two of them took the tables in a different order they
		// could wait on each other forever (Postgres error 40P01), so repeat the race to give a bad order a chance.
		for (let round = 0; round < 5; round += 1) {
			await run('TRUNCATE roles, gateway_configs, gateway_health CASCADE')
			await Promise.all(Array.from({ length: 6 }, () => seedReferenceData(db)))

			const counts = await run(
				`SELECT (SELECT count(*) FROM roles) AS roles, (SELECT count(*) FROM gateway_configs) AS configs,
				        (SELECT count(*) FROM gateway_health) AS health`,
			)

			expect(counts.rows, `round ${round}`).toEqual([{ roles: '3', configs: '3', health: '3' }])
		}
	})

	it('changes no row, not even updated_at, when several seeds run at once on a seeded database', async () => {
		const snapshot = () =>
			run(
				`SELECT 'role' AS kind, id::text, updated_at::text FROM roles
				 UNION ALL SELECT 'config', id::text, updated_at::text FROM gateway_configs
				 UNION ALL SELECT 'health', id::text, updated_at::text FROM gateway_health ORDER BY 1, 2`,
			)
		const before = await snapshot()

		await Promise.all(Array.from({ length: 4 }, () => seedReferenceData(db)))

		expect((await snapshot()).rows).toEqual(before.rows)
	})

	it('writes nothing at all when one of its inserts fails, so it never leaves a half seeded database', async () => {
		await run('TRUNCATE roles, gateway_configs, gateway_health CASCADE')

		// Break the last table the seed writes, at the database, so the roles and configs written before it are at risk.
		await run(
			`CREATE FUNCTION fail_health_insert() RETURNS trigger LANGUAGE plpgsql AS $$
			 BEGIN RAISE EXCEPTION 'injected failure'; END $$`,
		)
		await run(
			`CREATE TRIGGER fail_health_insert BEFORE INSERT ON gateway_health
			 FOR EACH ROW EXECUTE FUNCTION fail_health_insert()`,
		)

		try {
			await expect(seedReferenceData(db)).rejects.toThrow()
		} finally {
			await run('DROP TRIGGER fail_health_insert ON gateway_health')
			await run('DROP FUNCTION fail_health_insert()')
		}

		const counts = await run(
			`SELECT (SELECT count(*) FROM roles) AS roles, (SELECT count(*) FROM gateway_configs) AS configs,
			        (SELECT count(*) FROM gateway_health) AS health`,
		)

		expect(counts.rows).toEqual([{ roles: '0', configs: '0', health: '0' }])

		// And the seed works again once the fault is gone.
		await seedReferenceData(db)

		expect((await run('SELECT count(*) AS roles FROM roles')).rows).toEqual([{ roles: '3' }])
	})
})

describe('defaults and enum labels (AC-9)', () => {
	it('gives every status column the default the spec names', async () => {
		const result = await run(
			`SELECT table_name || '.' || column_name AS column_name, column_default FROM information_schema.columns
			 WHERE table_schema = 'public' AND column_name = 'status'`,
		)

		expect(
			Object.fromEntries(result.rows.map(row => [row.column_name, row.column_default])),
		).toEqual({
			'invoices.status': `'open'::"InvoiceStatus"`,
			'payments.status': `'pending'::"PaymentStatus"`,
			'payment_attempts.status': `'created'::"AttemptStatus"`,
			'refunds.status': `'pending'::"RefundStatus"`,
			'outbox_events.status': `'pending'::"OutboxStatus"`,
			'idempotency_keys.status': `'completed'::"IdempotencyStatus"`,
			'gateway_health.status': `'healthy'::"GatewayHealthStatus"`,
			'users.status': `'active'::"UserStatus"`,
			'installation_jobs.status': `'pending'::"JobStatus"`,
		})
	})

	it('fills the time columns the spec says default to now', async () => {
		const result = await run(
			`SELECT table_name || '.' || column_name AS column_name, column_default FROM information_schema.columns
			 WHERE table_schema = 'public'
			   AND (table_name, column_name) IN (('invoices', 'issued_at'), ('payment_events', 'received_at'),
			                                     ('credit_notes', 'issued_at'), ('outbox_events', 'available_at'))`,
		)

		expect(result.rows).toHaveLength(4)

		for (const row of result.rows) {
			expect(row.column_default, row.column_name).toMatch(/CURRENT_TIMESTAMP|now\(\)/i)
		}
	})

	it('uses exactly the enum labels the spec lists, and no other enum', async () => {
		const result = await run(
			`SELECT t.typname::text AS name, array_agg(e.enumlabel::text ORDER BY e.enumsortorder) AS labels
			 FROM pg_type t JOIN pg_enum e ON e.enumtypid = t.oid
			 WHERE t.typnamespace = 'public'::regnamespace GROUP BY t.typname`,
		)
		const found = Object.fromEntries(result.rows.map(row => [row.name, row.labels]))

		expect(found).toEqual({
			AuditAction: [
				'create',
				'update',
				'delete',
				'sign_in',
				'sign_out',
				'sign_out_all',
				'password_change',
				'password_reset',
				'email_verify',
				'account_lock',
				'user_status_change',
			],
			Currency: ['INR', 'USD'],
			JobStatus: ['pending', 'assigned', 'completed', 'cancelled'],
			SubmissionOutcome: ['accepted', 'needs_review', 'rejected'],
			MaterialKind: ['device', 'material'],
			EvidenceKind: ['photo', 'signature', 'speed_test'],
			Gateway: ['stripe', 'razorpay', 'cashfree'],
			UserStatus: ['active', 'suspended'],
			UserTokenType: ['email_verification', 'password_reset'],
			SessionRevokeReason: [
				'logout',
				'logout_all',
				'password_change',
				'password_reset',
				'reuse_detected',
				'admin',
			],
			InvoiceStatus: ['open', 'paid', 'void', 'credited'],
			PaymentStatus: ['pending', 'paid', 'failed', 'cancelled'],
			AttemptStatus: ['created', 'pending', 'succeeded', 'failed', 'cancelled'],
			RefundStatus: ['pending', 'succeeded', 'failed'],
			RefundReason: ['customer_request', 'excess_collection', 'other'],
			IdempotencyStatus: ['in_progress', 'completed'],
			GatewayHealthStatus: ['healthy', 'degraded', 'down'],
			OutboxStatus: ['pending', 'sent', 'dead'],
			PaymentEventOutcome: ['applied', 'duplicate_state', 'stale', 'unmatched', 'failed'],
		})
	})
})

describe('every foreign key column is indexed (spec conventions)', () => {
	it('has an index that starts with each *_id foreign key column', async () => {
		// Postgres does not index a foreign key by itself, so a delete or a join on it would scan the whole table.
		// A partial index does not count, because it only covers some rows.
		const result = await run(
			`SELECT c.conrelid::regclass::text || '.' || a.attname AS column_name
			 FROM pg_constraint c
			 CROSS JOIN LATERAL unnest(c.conkey) AS k(attnum)
			 JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum
			 WHERE c.contype = 'f' AND c.connamespace = 'public'::regnamespace AND a.attname LIKE '%\\_id'
			   AND NOT EXISTS (
			     SELECT 1 FROM pg_index i WHERE i.indrelid = c.conrelid AND i.indpred IS NULL AND i.indkey[0] = a.attnum
			   )
			 ORDER BY 1`,
		)

		expect(result.rows.map(row => row.column_name)).toEqual([])
	})
})

describe('credentials never live in these tables (spec security model)', () => {
	it('has no column that could hold a card number, a CVV or a gateway secret', async () => {
		const result = await run(
			`SELECT table_name || '.' || column_name AS column_name FROM information_schema.columns
			 WHERE table_schema = 'public' AND table_name <> '_prisma_migrations'
			   AND (column_name ~* '(card|cvv|cvc|secret|api_key|private_key)' OR column_name ~* '(^|_)pan($|_)')`,
		)

		expect(result.rows).toEqual([])
	})

	it('stores passwords and tokens only as hashes', async () => {
		const passwords = await run(
			`SELECT table_name || '.' || column_name AS column_name FROM information_schema.columns
			 WHERE table_schema = 'public' AND column_name ILIKE '%password%' ORDER BY 1`,
		)
		const tokens = await run(
			`SELECT table_name || '.' || column_name AS column_name FROM information_schema.columns
			 WHERE table_schema = 'public' AND column_name ILIKE '%token%' ORDER BY 1`,
		)

		expect(passwords.rows.map(row => row.column_name)).toEqual(['users.password_hash'])
		expect(tokens.rows.map(row => row.column_name)).toEqual([
			'sessions.previous_refresh_token_hash',
			'sessions.refresh_token_hash',
			'user_tokens.token_hash',
		])
	})

	it('keeps only flags and weights in gateway_configs', async () => {
		const result = await run(
			`SELECT column_name FROM information_schema.columns
			 WHERE table_schema = 'public' AND table_name = 'gateway_configs' ORDER BY 1`,
		)

		expect(result.rows.map(row => row.column_name)).toEqual([
			'created_at',
			'enabled',
			'gateway',
			'id',
			'updated_at',
			'updated_by_id',
			'weight',
		])
	})
})

describe('money is exact (spec: integers in minor units, no float)', () => {
	it('stores and returns an amount above 2^53 without losing a unit', async () => {
		const world = await buildWorld()
		const exact = '9007199254740993' // 2^53 + 1, the first integer a JavaScript number cannot hold
		const invoice = await createInvoice(world.customerId, world.branchId, { total_minor: exact })

		const raw = await run('SELECT total_minor::text AS total FROM invoices WHERE id = $1', [
			invoice.id,
		])
		const viaPrisma = await db.invoice.findUniqueOrThrow({
			where: { id: invoice.id },
			select: { totalMinor: true },
		})

		expect(raw.rows[0].total).toBe(exact)
		expect(viaPrisma.totalMinor).toBe(9007199254740993n)
	})

	it('rejects counters whose sum would overflow, instead of wrapping around to a small number', async () => {
		const world = await buildWorld()
		const biggest = '9223372036854775807'
		const invoice = await createInvoice(world.customerId, world.branchId, { total_minor: biggest })

		// 22003 is numeric_value_out_of_range: the CHECK sum fails loudly, so it can never wrap and pass.
		await expectViolation(
			() =>
				run('UPDATE invoices SET allocated_minor = $1, credited_minor = 1 WHERE id = $2', [
					biggest,
					invoice.id,
				]),
			'22003',
		)
	})
})

describe('credit note numbers (spec value sourcing)', () => {
	const issueCreditNote = async (world: World) => {
		const refundId = await createRefund(world.attempt, world.adminId, { status: 'succeeded' })
		const note = await client.query<{ number: number }>(
			`INSERT INTO credit_notes (id, invoice_id, refund_id, currency, amount_minor)
			 VALUES ($1, $2, $3, 'INR', 1000) RETURNING number`,
			[randomUUID(), world.invoice.id, refundId],
		)

		return note.rows[0].number
	}

	it('numbers credit notes from a sequence, one higher each time', async () => {
		const world = await buildWorld()
		const first = await issueCreditNote(world)
		const second = await issueCreditNote(world)

		expect(first).toBeGreaterThanOrEqual(1)
		expect(second).toBe(first + 1)
	})

	it('never reuses the number of a credit note that was rolled back', async () => {
		const world = await buildWorld()
		const refundId = await createRefund(world.attempt, world.adminId, { status: 'succeeded' })
		const insertNote = () =>
			client.query<{ number: number }>(
				`INSERT INTO credit_notes (id, invoice_id, refund_id, currency, amount_minor)
				 VALUES ($1, $2, $3, 'INR', 1000) RETURNING number`,
				[randomUUID(), world.invoice.id, refundId],
			)

		await run('BEGIN')

		const abandoned = (await insertNote()).rows[0].number

		await run('ROLLBACK')

		// A gap is accepted (spec 0002), a repeated number is not.
		const next = (await insertNote()).rows[0].number

		expect(next).toBeGreaterThan(abandoned)
	})
})

describe('rows made through Prisma follow the conventions (spec conventions)', () => {
	it('creates ids that are version 7 uuids', async () => {
		const branch = await db.branch.create({ data: { code: 'UUID7', name: 'Version check' } })

		// The version digit is the first character of the third group: xxxxxxxx-xxxx-Vxxx-xxxx-xxxxxxxxxxxx.
		expect(branch.id[14]).toBe('7')
	})

	it('stamps updated_at when a row changes and leaves created_at alone', async () => {
		const branch = await db.branch.create({ data: { code: 'STAMP', name: 'Before' } })
		const later = new Date('2031-05-06T07:08:09.123Z')

		// Only the clock is frozen, so the database connection still uses real timers.
		vi.useFakeTimers({ toFake: ['Date'] })
		vi.setSystemTime(later)

		try {
			const changed = await db.branch.update({ where: { id: branch.id }, data: { name: 'After' } })

			expect(changed.updatedAt).toEqual(later)
			expect(changed.createdAt).toEqual(branch.createdAt)
		} finally {
			vi.useRealTimers()
		}
	})

	it('maps the upper case Prisma enum names to the lower case database labels', async () => {
		const world = await buildWorld()
		const payment = await db.payment.findUniqueOrThrow({ where: { id: world.payment.id } })
		const raw = await run('SELECT status::text AS status FROM payments WHERE id = $1', [
			world.payment.id,
		])

		expect(payment.status).toBe('PENDING')
		expect(raw.rows[0].status).toBe('pending')
	})
})

describe('refund integrity (AC-13)', () => {
	const REFUND_ALLOCATION_KEY = 'refunds_allocation_id_payment_id_invoice_id_fkey'
	const noteFor = (world: World, refundId: string) => ({
		invoice_id: world.invoice.id,
		refund_id: refundId,
		currency: 'INR',
		amount_minor: 1000,
	})

	it('rejects a refund that names the allocation of another payment', async () => {
		const world = await buildWorld()
		const other = await buildOtherPayment(world)
		const otherAllocation = await createAllocation(other.payment)

		await expectViolation(
			() => createRefund(world.attempt, world.adminId, { allocation_id: otherAllocation }),
			FOREIGN_KEY,
			REFUND_ALLOCATION_KEY,
		)
	})

	it('accepts a refund that names its own allocation, and an excess refund that names none', async () => {
		const world = await buildWorld()

		await createRefund(world.attempt, world.adminId)
		await createRefund(world.attempt, world.adminId, {
			reason: 'excess_collection',
			allocation_reversed_minor: 0,
			excess_portion_minor: 1000,
		})
	})

	it('rejects a credit note for a refund that is still pending or has failed', async () => {
		const world = await buildWorld()
		const pending = await createRefund(world.attempt, world.adminId)
		const failed = await createRefund(world.attempt, world.adminId, { status: 'failed' })

		for (const refundId of [pending, failed]) {
			await expectViolation(
				() => insert('credit_notes', noteFor(world, refundId)),
				CHECK,
				'credit_notes_refund_succeeded_check',
			)
		}
	})

	it('accepts a credit note for a succeeded refund', async () => {
		const world = await buildWorld()
		const refundId = await createRefund(world.attempt, world.adminId, { status: 'succeeded' })

		await insert('credit_notes', noteFor(world, refundId))
	})

	it('rejects pointing an existing credit note at a refund that did not succeed', async () => {
		const world = await buildWorld()
		const succeeded = await createRefund(world.attempt, world.adminId, { status: 'succeeded' })
		const pending = await createRefund(world.attempt, world.adminId)
		const note = await insert('credit_notes', noteFor(world, succeeded))

		await expectViolation(
			() => run('UPDATE credit_notes SET refund_id = $1 WHERE id = $2', [pending, note]),
			CHECK,
			'credit_notes_refund_succeeded_check',
		)
	})

	describe('a refund leaves pending once', () => {
		const statusOf = async (refundId: string) =>
			(await run('SELECT status::text AS status FROM refunds WHERE id = $1', [refundId])).rows[0]
				.status
		const setStatus = (refundId: string, status: string) =>
			run('UPDATE refunds SET status = $1 WHERE id = $2', [status, refundId])

		it('lets a pending refund succeed, and lets another pending refund fail', async () => {
			const world = await buildWorld()
			const first = await createRefund(world.attempt, world.adminId)
			const second = await createRefund(world.attempt, world.adminId)

			await setStatus(first, 'succeeded')
			await setStatus(second, 'failed')

			expect([await statusOf(first), await statusOf(second)]).toEqual(['succeeded', 'failed'])
		})

		it.each([
			['succeeded', 'failed'],
			['succeeded', 'pending'],
			['failed', 'succeeded'],
			['failed', 'pending'],
		])('rejects changing a refund from %s to %s', async (from, to) => {
			const world = await buildWorld()
			const refundId = await createRefund(world.attempt, world.adminId, { status: from })

			await expectViolation(() => setStatus(refundId, to), CHECK, 'refunds_status_final_check')
			expect(await statusOf(refundId)).toBe(from)
		})

		it('still lets a finished refund change other columns, and write the same status again', async () => {
			const world = await buildWorld()
			const refundId = await createRefund(world.attempt, world.adminId, { status: 'succeeded' })

			await run('UPDATE refunds SET completed_at = now(), provider_refund_id = $1 WHERE id = $2', [
				're_9',
				refundId,
			])
			await setStatus(refundId, 'succeeded')
		})
	})

	it('has both triggers installed and enabled, because the drift check cannot see triggers', async () => {
		const result = await run(
			`SELECT tgname, tgrelid::regclass::text AS table_name, tgenabled FROM pg_trigger
			 WHERE NOT tgisinternal ORDER BY tgname`,
		)

		expect(result.rows).toEqual([
			{ tgname: 'credit_notes_refund_succeeded', table_name: 'credit_notes', tgenabled: 'O' },
			{ tgname: 'refunds_status_final', table_name: 'refunds', tgenabled: 'O' },
		])
	})

	it('has the helper flag a reversal that has no allocation behind it, even when a constraint was bypassed', async () => {
		const world = await buildWorld()

		let orphan: string | undefined

		try {
			// Fault injection: drop the CHECK for this test only, to prove the helper is a second line of defence.
			// It sits inside the try so that whatever fails below, the CHECK is put back (migrate deploy would not).
			await run('ALTER TABLE refunds DROP CONSTRAINT refunds_allocation_link_check')

			orphan = await createRefund(world.attempt, world.adminId, { allocation_id: null })

			const drift = await findCounterDrift(db)

			expect(
				drift.filter(row => row.counter === 'refunds.allocation').map(row => row.rowId),
			).toEqual([orphan])
			await expect(assertCountersConsistent(db)).rejects.toThrow('refunds.allocation')
		} finally {
			try {
				if (orphan) await run('DELETE FROM refunds WHERE id = $1', [orphan])
			} finally {
				await run('ALTER TABLE refunds DROP CONSTRAINT IF EXISTS refunds_allocation_link_check')
				await run(
					`ALTER TABLE refunds ADD CONSTRAINT refunds_allocation_link_check
					 CHECK ((allocation_reversed_minor > 0) = (allocation_id IS NOT NULL))`,
				)
			}
		}
	})
})

describe('the Prisma client path that rows 9, 19 and 21 use (AC-13)', () => {
	it('creates the whole chain through composite relations with connect, and the counters stay consistent', async () => {
		const role = await db.role.findUniqueOrThrow({ where: { name: 'customer' } })
		const admin = await db.role.findUniqueOrThrow({ where: { name: 'admin' } })
		const user = await db.user.create({
			data: {
				email: 'smoke@example.com',
				passwordHash: 'hash',
				role: { connect: { id: role.id } },
			},
		})
		const staff = await db.user.create({
			data: {
				email: 'smoke.admin@example.com',
				passwordHash: 'hash',
				role: { connect: { id: admin.id } },
			},
		})
		const customer = await db.customer.create({
			data: { name: 'Smoke', user: { connect: { id: user.id } } },
		})
		const branch = await db.branch.create({ data: { code: 'SMOKE', name: 'Smoke branch' } })
		const invoice = await db.invoice.create({
			data: {
				number: 'INV-SMOKE',
				currency: 'INR',
				totalMinor: 10000n,
				customer: { connect: { id: customer.id } },
				branch: { connect: { id: branch.id } },
			},
		})
		const payment = await db.payment.create({
			data: {
				amountMinor: 10000n,
				customer: { connect: { id: customer.id } },
				branch: { connect: { id: branch.id } },
				invoice: { connect: { id: invoice.id } },
			},
		})
		const attempt = await db.paymentAttempt.create({
			data: {
				attemptNumber: 1,
				gateway: 'STRIPE',
				status: 'SUCCEEDED',
				routingSnapshot: {},
				refundedMinor: 4000n,
				payment: { connect: { id: payment.id } },
			},
		})
		const allocation = await db.allocation.create({
			data: {
				amountMinor: 10000n,
				reversedMinor: 4000n,
				payment: { connect: { id: payment.id } },
				invoice: { connect: { id: invoice.id } },
			},
		})
		const refund = await db.refund.create({
			data: {
				amountMinor: 4000n,
				reason: 'CUSTOMER_REQUEST',
				allocationReversedMinor: 4000n,
				status: 'SUCCEEDED',
				attempt: { connect: { id: attempt.id } },
				payment: { connect: { id: payment.id } },
				invoice: { connect: { id: invoice.id } },
				allocation: { connect: { id: allocation.id } },
				requestedBy: { connect: { id: staff.id } },
			},
		})
		const note = await db.creditNote.create({
			data: { invoice: { connect: { id: invoice.id } }, refund: { connect: { id: refund.id } } },
		})

		await db.payment.update({
			where: { id: payment.id },
			data: { status: 'PAID', collectedMinor: 10000n, refundedMinor: 4000n, excessMinor: 0n },
		})
		await db.invoice.update({
			where: { id: invoice.id },
			data: { allocatedMinor: 6000n, creditedMinor: 4000n, status: 'PAID' },
		})

		// The copied columns came from the connected rows, not from the caller.
		expect(refund).toMatchObject({
			gateway: 'STRIPE',
			currency: 'INR',
			invoiceId: invoice.id,
			allocationId: allocation.id,
		})
		expect(note).toMatchObject({ currency: 'INR', amountMinor: 4000n })
		await assertCountersConsistent(db)
	})
})
