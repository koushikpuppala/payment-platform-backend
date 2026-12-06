import { ApiProperty, ApiSchema } from '@nestjs/swagger'
import { IsBoolean, IsInt, Max, Min } from 'class-validator'
import { ApiDateTime } from '../../../common/openapi/decorators/apiProperties.decorator.js'
import { Gateway, GatewayHealthStatus } from '../../../generated/prisma/client.js'

/** How a gateway has been doing, from its recent provider calls (the `GatewayHealth` schema). */
@ApiSchema({ name: 'GatewayHealth' })
export class GatewayHealthDto {
	@ApiProperty({ enum: GatewayHealthStatus, enumName: 'GatewayHealthStatus' })
	status!: GatewayHealthStatus

	@ApiProperty({ type: 'integer', example: 0 })
	consecutiveFailures!: number

	@ApiProperty({ type: 'string', nullable: true, example: 'timeout' })
	lastErrorCode!: string | null

	@ApiDateTime({ nullable: true })
	lastSuccessAt!: string | null

	@ApiDateTime({ nullable: true })
	lastFailureAt!: string | null
}

/** One payment gateway's switch, traffic share and health. No keys ever appear here (the `GatewayConfig` schema). */
@ApiSchema({ name: 'GatewayConfig' })
export class GatewayConfigDto {
	@ApiProperty({ enum: Gateway, enumName: 'Gateway' })
	gateway!: Gateway

	@ApiProperty({ example: true })
	enabled!: boolean

	@ApiProperty({
		type: 'integer',
		example: 100,
		description: 'The share of INR traffic among enabled, healthy gateways. 0 when disabled.',
	})
	weight!: number

	@ApiProperty({
		description: 'True when this deployment has the provider keys, so it can take payments.',
	})
	available!: boolean

	@ApiProperty({ type: GatewayHealthDto })
	health!: GatewayHealthDto
}

/** The body of `PUT /api/v1/gateways/:gateway`. */
@ApiSchema({ name: 'UpdateGatewayRequest' })
export class UpdateGatewayDto {
	@ApiProperty()
	@IsBoolean()
	enabled!: boolean

	@ApiProperty({
		type: 'integer',
		minimum: 0,
		maximum: 100,
		description: 'Above 0 when enabled, 0 when disabled.',
	})
	@IsInt()
	@Min(0)
	@Max(100)
	weight!: number
}
