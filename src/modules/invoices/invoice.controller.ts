import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common'
import { ApiOperation, ApiTags } from '@nestjs/swagger'
import { CurrentAuth } from '../../common/decorators/currentAuth.decorator.js'
import { Message } from '../../common/decorators/message.decorator.js'
import { RequireRole } from '../../common/decorators/requireRole.decorator.js'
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
 * A signed in customer's own invoices, read only. The role check is a stand in: row 10 replaces
 * `@RequireRole('customer')` with the `invoices.read` permission and the shared row scope rule.
 */
@Controller('invoices')
@ApiTags('Invoices')
@RequireRole('customer')
export class InvoiceController {
	constructor(private readonly invoices: InvoiceService) {}

	@Get()
	@Message('Invoices fetched successfully.')
	@ApiOperation({
		summary: 'List my invoices',
		description:
			"Only the caller's own invoices, newest issued first unless `sort` says otherwise.",
	})
	@ApiPaginatedEnvelope(InvoiceSummaryDto)
	@ApiStandardErrors()
	list(@CurrentAuth() auth: AuthContext, @Query() query: QueryInvoiceDto) {
		return this.invoices.list(auth, query)
	}

	@Get(':id')
	@Message('Invoice fetched successfully.')
	@ApiOperation({
		summary: 'Get one of my invoices',
		description:
			"With its items and money fields. Another customer's invoice answers 404, the same as a missing one.",
	})
	@ApiEnvelope(InvoiceDetailDto)
	@ApiStandardErrors()
	get(@CurrentAuth() auth: AuthContext, @Param('id', new ParseUUIDPipe()) id: string) {
		return this.invoices.get(auth, id)
	}
}
