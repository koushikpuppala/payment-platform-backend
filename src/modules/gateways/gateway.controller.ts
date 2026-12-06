import { Controller, Get, Query } from '@nestjs/common'
import { ApiOperation, ApiTags } from '@nestjs/swagger'
import { Message } from '../../common/decorators/message.decorator.js'
import { RequirePermission } from '../../common/decorators/requirePermission.decorator.js'
import { ApiPaginatedEnvelope } from '../../common/openapi/decorators/apiEnvelope.decorator.js'
import { ApiStandardErrors } from '../../common/openapi/decorators/apiStandardErrors.decorator.js'
import { GatewayConfigDto } from './dto/gatewayConfig.dto.js'
import { QueryGatewayDto } from './dto/queryGateway.dto.js'
import { GatewayService } from './gateway.service.js'

/** Gateway settings, for admins only (`gateways.manage`). Changing weights arrives in row 17 under the same key. */
@Controller('gateways')
@ApiTags('Gateways')
export class GatewayController {
	constructor(private readonly gateways: GatewayService) {}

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
