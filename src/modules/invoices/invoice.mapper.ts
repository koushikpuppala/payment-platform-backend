import { toMoney } from '../../common/utils/money.js'
import type { Invoice, InvoiceItem } from '../../generated/prisma/client.js'
import type { InvoiceWithItems } from '../../types/invoice.js'
import { InvoiceStatus } from '../../generated/prisma/client.js'
import type { InvoiceDetailDto, InvoiceItemDto, InvoiceSummaryDto } from './dto/invoice.dto.js'

/**
 * What is still owed (spec 0006 child 0001, AC-3): total - allocated - credited, worked out on read and never
 * stored. Only an open invoice owes anything: paid, void and credited ones show 0.
 */
export const outstandingMinor = (
	row: Pick<Invoice, 'status' | 'totalMinor' | 'allocatedMinor' | 'creditedMinor'>,
): bigint => {
	if (row.status !== InvoiceStatus.OPEN) return 0n

	const owed = row.totalMinor - row.allocatedMinor - row.creditedMinor

	return owed > 0n ? owed : 0n
}

/** Row to list shape, field by field, so a new column never reaches a client by accident. */
export const toInvoiceSummaryDto = (row: Invoice): InvoiceSummaryDto => ({
	id: row.id,
	number: row.number,
	status: row.status,
	issuedAt: row.issuedAt.toISOString(),
	dueAt: row.dueAt ? row.dueAt.toISOString() : null,
	total: toMoney(row.totalMinor, row.currency),
	outstanding: toMoney(outstandingMinor(row), row.currency),
})

const toItemDto = (item: InvoiceItem, row: Invoice): InvoiceItemDto => ({
	id: item.id,
	description: item.description,
	quantity: item.quantity,
	unitAmount: toMoney(item.unitAmountMinor, row.currency),
	amount: toMoney(item.amountMinor, row.currency),
})

export const toInvoiceDetailDto = (row: InvoiceWithItems): InvoiceDetailDto => ({
	...toInvoiceSummaryDto(row),
	allocated: toMoney(row.allocatedMinor, row.currency),
	credited: toMoney(row.creditedMinor, row.currency),
	serviceReference: row.serviceReference
		? { code: row.serviceReference.code, label: row.serviceReference.label }
		: null,
	items: [...row.items]
		.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id))
		.map(item => toItemDto(item, row)),
})
