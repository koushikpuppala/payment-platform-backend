import { Body, Controller, Get, Post, Query } from '@nestjs/common'
import { ApiOperation, ApiTags } from '@nestjs/swagger'
import { CurrentAuth } from '../../common/decorators/currentAuth.decorator.js'
import { IdempotencyKey } from '../../common/decorators/idempotencyKey.decorator.js'
import { IdempotentRoute } from '../../common/decorators/idempotentRoute.decorator.js'
import { Message } from '../../common/decorators/message.decorator.js'
import { RequirePermission } from '../../common/decorators/requirePermission.decorator.js'
import {
	ApiEnvelope,
	ApiPaginatedEnvelope,
} from '../../common/openapi/decorators/apiEnvelope.decorator.js'
import { ApiStandardErrors } from '../../common/openapi/decorators/apiStandardErrors.decorator.js'
import type { AuthContext } from '../../types/auth.js'
import { CreateRefundDto, QueryRefundDto, RefundDto } from './dto/refund.dto.js'
import { RefundService } from './refund.service.js'

/** Refunds: staff and admin create them (`refunds.create`), anyone who may read a payment lists its refunds. */
@Controller('refunds')
@ApiTags('Refunds')
export class RefundController {
	constructor(private readonly refunds: RefundService) {}

	@Post()
	@RequirePermission('refunds.create')
	@IdempotentRoute()
	@Message('Refund started successfully.')
	@ApiOperation({
		summary: 'Refund part or all of a succeeded attempt',
		description:
			'Reserves the money at once and asks the provider in the background. The refund is `PENDING` until a verified provider answer. `EXCESS_COLLECTION` refunds money collected beyond the invoice, the other reasons reverse part of what was allocated to it. The caller must be able to see the payment (staff: their branches).',
	})
	@ApiEnvelope(RefundDto, 201)
	@ApiStandardErrors()
	create(
		@CurrentAuth() auth: AuthContext,
		@IdempotencyKey() key: string,
		@Body() dto: CreateRefundDto,
	) {
		return this.refunds.create(auth, key, dto)
	}

	@Get()
	@RequirePermission('payments.read')
	@Message('Refunds fetched successfully.')
	@ApiOperation({ summary: 'List refunds', description: 'Refunds of payments the caller may see.' })
	@ApiPaginatedEnvelope(RefundDto)
	@ApiStandardErrors()
	list(@CurrentAuth() auth: AuthContext, @Query() query: QueryRefundDto) {
		return this.refunds.list(auth, query)
	}
}
