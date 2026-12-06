import { Injectable } from '@nestjs/common'
import { AppException } from '../../common/errors/appException.js'
import { PaginationService } from '../../common/service/pagination.service.js'
import { toOrderBy } from '../../common/utils/sort.js'
import { DatabaseService } from '../../database/database.service.js'
import type { Prisma } from '../../generated/prisma/client.js'
import type { Paginated } from '../../types/api.js'
import type { AuthContext } from '../../types/auth.js'
import type { InvoiceDetailDto, InvoiceSummaryDto } from './dto/invoice.dto.js'
import type { QueryInvoiceDto } from './dto/queryInvoice.dto.js'
import { toInvoiceDetailDto, toInvoiceSummaryDto } from './invoice.mapper.js'

/**
 * A customer's own invoices (spec 0006 child 0001). Who may see a row is decided here, from the signed in user:
 * the customer found by `customers.user_id`. The path or query never decides it. A row that is someone else's
 * answers exactly like a row that does not exist, so a customer cannot learn that another invoice is there.
 * Row 10 moves this rule into `AccessScopeService`.
 */
@Injectable()
export class InvoiceService {
	constructor(
		private readonly db: DatabaseService,
		private readonly pagination: PaginationService,
	) {}

	async list(auth: AuthContext, query: QueryInvoiceDto): Promise<Paginated<InvoiceSummaryDto>> {
		const window = this.pagination.resolve(query)
		const customerId = await this.customerIdOf(auth)

		// A signed in customer user always has a customer row. Without one the list is empty, not an error.
		if (!customerId) return this.pagination.build([], 0, window)

		const where: Prisma.InvoiceWhereInput = {
			customerId,
			...(query.status ? { status: query.status } : {}),
		}

		const [rows, total] = await this.db.$transaction([
			this.db.invoice.findMany({
				where,
				orderBy: toOrderBy(query.sort, '-issuedAt'),
				skip: window.skip,
				take: window.take,
			}),
			this.db.invoice.count({ where }),
		])

		return this.pagination.build(rows.map(toInvoiceSummaryDto), total, window)
	}

	async get(auth: AuthContext, id: string): Promise<InvoiceDetailDto> {
		const customerId = await this.customerIdOf(auth)
		const row = customerId
			? await this.db.invoice.findFirst({
					where: { id, customerId },
					include: { items: true, serviceReference: true },
				})
			: null

		if (!row) throw new AppException('NOT_FOUND', 'Invoice not found.')

		return toInvoiceDetailDto(row)
	}

	private async customerIdOf(auth: AuthContext): Promise<string | null> {
		const customer = await this.db.customer.findUnique({
			where: { userId: auth.userId },
			select: { id: true },
		})

		return customer?.id ?? null
	}
}
