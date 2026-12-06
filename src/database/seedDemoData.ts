import { PasswordService } from '../modules/auth/password.service.js'
import { codePointLength } from '../common/validators/passwordLength.validator.js'
import { normaliseEmail } from '../common/utils/normaliseEmail.js'
import {
	AttemptStatus,
	Currency,
	Gateway,
	InvoiceStatus,
	PaymentStatus,
	type Prisma,
} from '../generated/prisma/client.js'
import type { DemoInvoice, DemoItem, SeedAdminOptions, SeedDemoOptions } from '../types/seed.js'
import type { DatabaseService } from './database.service.js'

const PASSWORD_MIN = 12
const PASSWORD_MAX = 128

// Fixed literals on purpose (spec 0006 child 0001, Value sourcing): there is no invoice number generator yet.
const DEMO_BRANCHES = [
	{ code: 'MAIN', name: 'Main branch' },
	{ code: 'NORTH', name: 'North branch' },
]

const DEMO_CUSTOMERS = [
	{ email: 'asha@example.test', name: 'Asha Rao' },
	{ email: 'ben@example.test', name: 'Ben Carter' },
]

const DEMO_SERVICES = [
	{ customerEmail: 'asha@example.test', code: 'ACC-1001', label: 'Annual maintenance' },
]

const DEMO_INVOICES: DemoInvoice[] = [
	{
		number: 'INV-2026-0001',
		customerEmail: 'asha@example.test',
		branchCode: 'MAIN',
		currency: Currency.INR,
		status: InvoiceStatus.OPEN,
		issuedAt: new Date('2026-11-01T09:00:00.000Z'),
		dueAt: new Date('2026-11-30T09:00:00.000Z'),
		serviceCode: 'ACC-1001',
		items: [
			{ description: 'Annual maintenance plan', quantity: 1, unitAmountMinor: 1_200_000n },
			{ description: 'Extra site visit', quantity: 2, unitAmountMinor: 250_000n },
		],
	},
	{
		number: 'INV-2026-0002',
		customerEmail: 'ben@example.test',
		branchCode: 'NORTH',
		currency: Currency.USD,
		status: InvoiceStatus.OPEN,
		issuedAt: new Date('2026-11-05T09:00:00.000Z'),
		dueAt: new Date('2026-12-05T09:00:00.000Z'),
		serviceCode: null,
		items: [{ description: 'Consulting hours', quantity: 5, unitAmountMinor: 2_500n }],
	},
	{
		number: 'INV-2026-0003',
		customerEmail: 'asha@example.test',
		branchCode: 'NORTH',
		currency: Currency.INR,
		status: InvoiceStatus.PAID,
		issuedAt: new Date('2026-10-10T09:00:00.000Z'),
		dueAt: new Date('2026-10-31T09:00:00.000Z'),
		serviceCode: null,
		items: [{ description: 'Installation fee', quantity: 1, unitAmountMinor: 800_000n }],
		paid: true,
	},
	{
		number: 'INV-2026-0004',
		customerEmail: 'ben@example.test',
		branchCode: 'MAIN',
		currency: Currency.USD,
		status: InvoiceStatus.VOID,
		issuedAt: new Date('2026-10-20T09:00:00.000Z'),
		dueAt: null,
		serviceCode: null,
		items: [{ description: 'Cancelled order', quantity: 1, unitAmountMinor: 3_000n }],
	},
]

const total = (items: DemoItem[]): bigint =>
	items.reduce((sum, item) => sum + BigInt(item.quantity) * item.unitAmountMinor, 0n)

const roleId = async (tx: Prisma.TransactionClient, name: string): Promise<string> =>
	(await tx.role.findUniqueOrThrow({ where: { name } })).id

// Creates the user when the email is new and leaves an existing one exactly as it is (running again never
// changes a password).
const ensureUser = async (
	tx: Prisma.TransactionClient,
	email: string,
	role: string,
	passwordHash: string,
) => {
	const existing = await tx.user.findUnique({ where: { email } })

	if (existing) return existing

	return tx.user.create({
		data: { email, passwordHash, roleId: await roleId(tx, role), emailVerifiedAt: new Date() },
	})
}

/**
 * Demo data for local and test databases (spec 0006 child 0001, AC-5): two branches, two customers with users,
 * one staff user, one admin and four invoices, one of them paid with the payment, attempt and allocation behind it.
 * Safe to run twice: every row that exists is left as it is. It refuses to run in production.
 */
export const seedDemoData = async (
	db: DatabaseService,
	options: SeedDemoOptions,
): Promise<void> => {
	if (options.production) throw new Error('Demo data is refused when NODE_ENV=production')

	if (!options.password)
		throw new Error('SEED_DEMO_PASSWORD is required when SEED_DEMO_DATA is true')

	const passwordHash = await new PasswordService().hash(options.password)

	await db.$transaction(async tx => {
		await tx.branch.createMany({ data: DEMO_BRANCHES, skipDuplicates: true })

		const customers = new Map<string, string>()

		for (const { email, name } of DEMO_CUSTOMERS) {
			const user = await ensureUser(tx, email, 'customer', passwordHash)
			const customer = await tx.customer.upsert({
				where: { userId: user.id },
				create: { userId: user.id, name },
				update: {},
			})

			customers.set(email, customer.id)
		}

		const staff = await ensureUser(tx, 'staff@example.test', 'staff', passwordHash)
		const main = await tx.branch.findUniqueOrThrow({ where: { code: 'MAIN' } })

		await tx.userBranch.createMany({
			data: [{ userId: staff.id, branchId: main.id }],
			skipDuplicates: true,
		})
		await ensureUser(tx, 'admin@example.test', 'admin', passwordHash)

		for (const { customerEmail, code, label } of DEMO_SERVICES) {
			await tx.serviceReference.createMany({
				data: [{ customerId: customers.get(customerEmail) as string, code, label }],
				skipDuplicates: true,
			})
		}

		for (const demo of DEMO_INVOICES) {
			if (await tx.invoice.findUnique({ where: { number: demo.number } })) continue

			const customerId = customers.get(demo.customerEmail) as string
			const branch = await tx.branch.findUniqueOrThrow({ where: { code: demo.branchCode } })
			const sum = total(demo.items)
			const service = demo.serviceCode
				? await tx.serviceReference.findUniqueOrThrow({
						where: { customerId_code: { customerId, code: demo.serviceCode } },
					})
				: null

			const invoice = await tx.invoice.create({
				data: {
					number: demo.number,
					customerId,
					branchId: branch.id,
					serviceReferenceId: service?.id ?? null,
					currency: demo.currency,
					totalMinor: sum,
					allocatedMinor: demo.paid ? sum : 0n,
					status: demo.status,
					issuedAt: demo.issuedAt,
					dueAt: demo.dueAt,
					items: {
						create: demo.items.map(item => ({
							description: item.description,
							quantity: item.quantity,
							unitAmountMinor: item.unitAmountMinor,
							amountMinor: BigInt(item.quantity) * item.unitAmountMinor,
						})),
					},
				},
			})

			if (!demo.paid) continue

			// The money behind a paid invoice: one paid payment, its one succeeded attempt, one allocation. The counters
			// match what `assertCountersConsistent` recomputes. `provider_reference` stays null: no real charge exists.
			const payment = await tx.payment.create({
				data: {
					customerId,
					invoiceId: invoice.id,
					branchId: branch.id,
					amountMinor: sum,
					currency: demo.currency,
					status: PaymentStatus.PAID,
					collectedMinor: sum,
					excessMinor: 0n,
				},
			})

			await tx.paymentAttempt.create({
				data: {
					paymentId: payment.id,
					attemptNumber: 1,
					gateway: Gateway.STRIPE,
					status: AttemptStatus.SUCCEEDED,
					amountMinor: sum,
					currency: demo.currency,
					providerReference: null,
					routingSnapshot: { gateway: 'stripe', reason: 'seed' },
					startedAt: demo.issuedAt,
					completedAt: demo.issuedAt,
				},
			})
			await tx.allocation.create({
				data: {
					paymentId: payment.id,
					invoiceId: invoice.id,
					currency: demo.currency,
					amountMinor: sum,
				},
			})
		}
	})
}

/**
 * Creates the one first admin (spec 0006 child 0001, AC-9) so a real database has someone who can call `POST /users`.
 * Works in production. An admin who already has that email is left as is. The password is never logged.
 */
export const seedAdmin = async (db: DatabaseService, options: SeedAdminOptions): Promise<void> => {
	const email = normaliseEmail(options.email)
	const length = codePointLength(options.password)

	if (!email.includes('@')) throw new Error('SEED_ADMIN_EMAIL is not an email address')

	if (length < PASSWORD_MIN || length > PASSWORD_MAX)
		throw new Error(
			`SEED_ADMIN_PASSWORD must be between ${PASSWORD_MIN} and ${PASSWORD_MAX} characters`,
		)

	const passwordHash = await new PasswordService().hash(options.password)

	await db.$transaction(tx => ensureUser(tx, email, 'admin', passwordHash))
}
