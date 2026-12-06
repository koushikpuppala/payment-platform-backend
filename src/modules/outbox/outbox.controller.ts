import { Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common'
import { ApiOperation, ApiTags } from '@nestjs/swagger'
import { CurrentAuth } from '../../common/decorators/currentAuth.decorator.js'
import { Message } from '../../common/decorators/message.decorator.js'
import { RequirePermission } from '../../common/decorators/requirePermission.decorator.js'
import {
	ApiNullEnvelope,
	ApiPaginatedEnvelope,
} from '../../common/openapi/decorators/apiEnvelope.decorator.js'
import { ApiStandardErrors } from '../../common/openapi/decorators/apiStandardErrors.decorator.js'
import type { AuthContext } from '../../types/auth.js'
import { OutboxEventDto } from './dto/outboxEvent.dto.js'
import { QueryOutboxDto } from './dto/queryOutbox.dto.js'
import { OutboxService } from './outbox.service.js'

/** Background jobs. Every branch's jobs show here, so this is for admin only (`gateways.manage`). */
@Controller('outbox')
@ApiTags('Outbox')
export class OutboxController {
	constructor(private readonly outbox: OutboxService) {}

	@Get()
	@RequirePermission('gateways.manage')
	@Message('Jobs fetched successfully.')
	@ApiOperation({
		summary: 'List background jobs',
		description: 'Newest first. Filter with `status`, for example `DEAD`. Never the payload.',
	})
	@ApiPaginatedEnvelope(OutboxEventDto)
	@ApiStandardErrors()
	list(@Query() query: QueryOutboxDto) {
		return this.outbox.list(query)
	}

	@Post(':id/requeue')
	@HttpCode(200)
	@RequirePermission('gateways.manage')
	@Message('Job requeued.')
	@ApiOperation({
		summary: 'Requeue a dead job',
		description: 'Only a dead job. It runs again with a clean attempt count.',
	})
	@ApiNullEnvelope()
	@ApiStandardErrors()
	async requeue(@Param('id', new ParseUUIDPipe()) id: string, @CurrentAuth() auth: AuthContext) {
		await this.outbox.requeue(id, auth)

		return null
	}
}
