import { Body, Controller, Get, Param, ParseEnumPipe, Put, Query } from '@nestjs/common'
import { ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger'
import { CurrentAuth } from '../../common/decorators/currentAuth.decorator.js'
import { Gateway } from '../../generated/prisma/client.js'
import type { AuthContext } from '../../types/auth.js'
import { Message } from '../../common/decorators/message.decorator.js'
import { RequirePermission } from '../../common/decorators/requirePermission.decorator.js'
import {
	ApiEnvelope,
	ApiPaginatedEnvelope,
} from '../../common/openapi/decorators/apiEnvelope.decorator.js'
import { ApiStandardErrors } from '../../common/openapi/decorators/apiStandardErrors.decorator.js'
import { GatewayConfigDto, UpdateGatewayDto } from './dto/gatewayConfig.dto.js'
import { QueryGatewayDto } from './dto/queryGateway.dto.js'
import { GatewayService } from './gateway.service.js'

/** Gateway settings, for admins only (`gateways.manage`). Changing weights arrives in row 17 under the same key. */
@Controller('gateways')
@ApiTags('Gateways')
export class GatewayController {
	constructor(private readonly gateways: GatewayService) {}

	@Put(':gateway')
	@RequirePermission('gateways.manage')
	@Message('Gateway updated successfully.')
	@ApiParam({ name: 'gateway', enum: Gateway, enumName: 'Gateway' })
	@ApiOperation({
		summary: 'Switch a gateway on or off and set its weight',
		description:
			'An enabled gateway needs a weight above 0 and provider keys on this server. The last enabled gateway cannot be switched off. Applies to the next attempt.',
	})
	@ApiEnvelope(GatewayConfigDto)
	@ApiStandardErrors()
	update(
		@CurrentAuth() auth: AuthContext,
		@Param('gateway', new ParseEnumPipe(Gateway)) gateway: Gateway,
		@Body() dto: UpdateGatewayDto,
	) {
		return this.gateways.update(auth, gateway, dto)
	}

	@Get()
	@RequirePermission('gateways.manage')
	@Message('Gateways fetched successfully.')
	@ApiOperation({
		summary: 'List the gateway configs',
		description: 'Each gateway with its switch and weight. Secrets never leave the server.',
	})
	@ApiPaginatedEnvelope(GatewayConfigDto)
	@ApiStandardErrors()
	list(@Query() query: QueryGatewayDto) {
		return this.gateways.list(query)
	}
}
