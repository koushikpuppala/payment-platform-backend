import type { Currency, InvoiceStatus } from '../generated/prisma/client.js'

/** The shapes the seed script works with (spec 0006 child 0001). */
export type DemoItem = { description: string; quantity: number; unitAmountMinor: bigint }

export type DemoInvoice = {
	number: string
	customerEmail: string
	branchCode: string
	currency: Currency
	status: InvoiceStatus
	issuedAt: Date
	dueAt: Date | null
	serviceCode: string | null
	items: DemoItem[]
	paid?: boolean
}

export type SeedDemoOptions = { password: string | undefined; production: boolean }

export type SeedAdminOptions = { email: string; password: string }
