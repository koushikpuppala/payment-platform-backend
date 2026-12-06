import { ApiProperty, ApiSchema } from '@nestjs/swagger'
import { ApiDateTime, ApiUuid } from '../../../common/openapi/decorators/apiProperties.decorator.js'
import { OutboxStatus } from '../../../generated/prisma/client.js'

/** One background job as an admin sees it (the `OutboxEvent` schema). Never the payload. */
@ApiSchema({ name: 'OutboxEvent' })
export class OutboxEventDto {
	@ApiUuid()
	id!: string

	@ApiProperty({ example: 'payment.reconcile' })
	type!: string

	@ApiProperty({ example: 'payment_attempt' })
	aggregateType!: string

	@ApiProperty()
	aggregateId!: string

	@ApiProperty({ enum: OutboxStatus, enumName: 'OutboxStatus' })
	status!: OutboxStatus

	@ApiProperty({ type: 'integer' })
	attempts!: number

	@ApiProperty({ type: 'string', nullable: true, example: 'provider_error' })
	lastError!: string | null

	@ApiDateTime()
	createdAt!: string

	@ApiDateTime()
	availableAt!: string
}
