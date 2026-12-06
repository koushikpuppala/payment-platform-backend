import type { Invoice, InvoiceItem, ServiceReference } from '../generated/prisma/client.js'

/** An invoice row with the rows the detail answer needs. */
export type InvoiceWithItems = Invoice & {
	items: InvoiceItem[]
	serviceReference: ServiceReference | null
}
