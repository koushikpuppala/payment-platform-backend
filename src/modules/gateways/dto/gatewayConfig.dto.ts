import { ApiProperty, ApiSchema } from '@nestjs/swagger'
import { Gateway } from '../../../generated/prisma/client.js'

/** One payment gateway's switch and traffic share (the `GatewayConfig` schema). No keys ever appear here. */
@ApiSchema({ name: 'GatewayConfig' })
export class GatewayConfigDto {
	@ApiProperty({ enum: Gateway, enumName: 'Gateway' })
	gateway!: Gateway

	@ApiProperty({ example: true })
	enabled!: boolean

	@ApiProperty({
		type: 'integer',
		example: 100,
		description: 'The share of traffic among enabled gateways. Changing it arrives in row 17.',
	})
	weight!: number
}
