import { Injectable } from '@nestjs/common'
import { AppException } from '../../common/errors/appException.js'
import { AccessScopeService } from '../../common/auth/accessScope.service.js'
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
 * Invoices a caller may see (spec 0006 child 0001 and 0004). Which rows is decided by `AccessScopeService` from the
 * signed in user: a customer's own, a staff user's branches, all for an admin. The path or query never decides it. A
 * row outside the scope answers exactly like a row that does not exist, so nobody can learn that another invoice is there.
 */
@Injectable()
export class InvoiceService {
	constructor(
		private readonly db: DatabaseService,
		private readonly pagination: PaginationService,
		private readonly scope: AccessScopeService,
	) {}

	async list(auth: AuthContext, query: QueryInvoiceDto): Promise<Paginated<InvoiceSummaryDto>> {
		const window = this.pagination.resolve(query)
		const where: Prisma.InvoiceWhereInput = {
			...(await this.scope.invoiceWhere(auth)),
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
		const row = await this.db.invoice.findFirst({
			where: { id, ...(await this.scope.invoiceWhere(auth)) },
			include: { items: true, serviceReference: true },
		})

		if (!row) throw new AppException('NOT_FOUND', 'Invoice not found.')

		return toInvoiceDetailDto(row)
	}
}
