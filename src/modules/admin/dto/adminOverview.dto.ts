import { ApiProperty, ApiSchema } from '@nestjs/swagger'
import { ApiDateTime, ApiUuid } from '../../../common/openapi/decorators/apiProperties.decorator.js'
import { Gateway, PaymentStatus } from '../../../generated/prisma/client.js'
import { GatewayConfigDto } from '../../gateways/dto/gatewayConfig.dto.js'

/** How many payments reached one status in the window (the `StatusCount` schema). */
@ApiSchema({ name: 'StatusCount' })
export class StatusCountDto {
	@ApiProperty({ enum: PaymentStatus, enumName: 'PaymentStatus' })
	status!: PaymentStatus

	@ApiProperty({ type: 'integer' })
	count!: number
}

/** A recent failed attempt (the `RecentFailure` schema). */
@ApiSchema({ name: 'RecentFailure' })
export class RecentFailureDto {
	@ApiUuid()
	paymentId!: string

	@ApiProperty({ example: 'INV-2026-0001' })
	invoiceNumber!: string

	@ApiProperty({ enum: Gateway, enumName: 'Gateway' })
	gateway!: Gateway

	@ApiProperty({ type: 'string', nullable: true, example: 'timeout' })
	failureCode!: string | null

	@ApiDateTime()
	at!: string
}

/** What the admin dashboard shows (the `AdminOverview` schema). */
@ApiSchema({ name: 'AdminOverview' })
export class AdminOverviewDto {
	@ApiProperty({ type: 'integer', example: 7 })
	windowDays!: number

	@ApiProperty({ type: [StatusCountDto] })
	payments!: StatusCountDto[]

	@ApiProperty({ type: [GatewayConfigDto] })
	gateways!: GatewayConfigDto[]

	@ApiProperty({ type: [RecentFailureDto] })
	recentFailures!: RecentFailureDto[]

	@ApiProperty({ type: 'integer', description: 'Background jobs that gave up and need a requeue.' })
	deadJobs!: number
}
