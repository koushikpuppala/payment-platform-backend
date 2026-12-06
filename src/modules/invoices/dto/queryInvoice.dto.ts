import { ApiPropertyOptional } from '@nestjs/swagger'
import { IsEnum, IsIn, IsOptional } from 'class-validator'
import { PageQueryDto } from '../../../common/dto/pageQuery.dto.js'
import { withDescending } from '../../../common/utils/sort.js'
import { InvoiceStatus } from '../../../generated/prisma/client.js'

/**
 * What invoices may be sorted by. Not `total`: paise and cents are not comparable. A leading `-` means descending.
 */
export const INVOICE_SORTS = withDescending(['issuedAt', 'dueAt', 'number'] as const)

/** The query string of GET /api/v1/invoices, for example `?status=open&sort=-dueAt&page=1&limit=20`. */
export class QueryInvoiceDto extends PageQueryDto {
	@ApiPropertyOptional({ enum: INVOICE_SORTS, default: '-issuedAt' })
	@IsOptional()
	@IsIn(INVOICE_SORTS)
	sort?: (typeof INVOICE_SORTS)[number]

	@ApiPropertyOptional({ enum: InvoiceStatus, enumName: 'InvoiceStatus' })
	@IsOptional()
	@IsEnum(InvoiceStatus)
	status?: InvoiceStatus
}
