import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common'
import { ApiOperation, ApiTags } from '@nestjs/swagger'
import { CurrentAuth } from '../../common/decorators/currentAuth.decorator.js'
import { Message } from '../../common/decorators/message.decorator.js'
import { RequirePermission } from '../../common/decorators/requirePermission.decorator.js'
import {
	ApiEnvelope,
	ApiPaginatedEnvelope,
} from '../../common/openapi/decorators/apiEnvelope.decorator.js'
import { ApiStandardErrors } from '../../common/openapi/decorators/apiStandardErrors.decorator.js'
import type { AuthContext } from '../../types/auth.js'
import { InvoiceDetailDto, InvoiceSummaryDto } from './dto/invoice.dto.js'
import { QueryInvoiceDto } from './dto/queryInvoice.dto.js'
import { InvoiceService } from './invoice.service.js'

/**
 * Invoices, read only. Every role holds `invoices.read`; `AccessScopeService` decides which rows each one sees:
 * a customer their own, staff their branches, an admin all.
 */
@Controller('invoices')
@ApiTags('Invoices')
export class InvoiceController {
	constructor(private readonly invoices: InvoiceService) {}

	@Get()
	@RequirePermission('invoices.read')
	@Message('Invoices fetched successfully.')
	@ApiOperation({
		summary: 'List my invoices',
		description:
			"Only the invoices the caller may see (a customer's own, a staff user's branches, all for an admin), newest issued first unless `sort` says otherwise.",
	})
	@ApiPaginatedEnvelope(InvoiceSummaryDto)
	@ApiStandardErrors()
	list(@CurrentAuth() auth: AuthContext, @Query() query: QueryInvoiceDto) {
		return this.invoices.list(auth, query)
	}

	@Get(':id')
	@RequirePermission('invoices.read')
	@Message('Invoice fetched successfully.')
	@ApiOperation({
		summary: 'Get one of my invoices',
		description:
			"With its items and money fields. An invoice outside the caller's scope answers 404, the same as a missing one.",
	})
	@ApiEnvelope(InvoiceDetailDto)
	@ApiStandardErrors()
	get(@CurrentAuth() auth: AuthContext, @Param('id', new ParseUUIDPipe()) id: string) {
		return this.invoices.get(auth, id)
	}
}
