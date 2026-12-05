import { ApiProperty, ApiSchema } from '@nestjs/swagger'

/** The answer of `GET /api/health` (the `HealthStatus` schema). */
@ApiSchema({ name: 'HealthStatus' })
export class HealthStatusDto {
	@ApiProperty({ enum: ['ok'], example: 'ok' })
	status!: 'ok'
}

/** Whether each dependency answered (the `ReadinessChecks` schema). */
@ApiSchema({ name: 'ReadinessChecks' })
export class ReadinessChecksDto {
	@ApiProperty({ example: true })
	database!: boolean

	@ApiProperty({ example: true })
	redis!: boolean
}

/** The answer of `GET /api/health/ready` when everything is up (the `Readiness` schema). */
@ApiSchema({ name: 'Readiness' })
export class ReadinessDto {
	@ApiProperty({ enum: ['ok'], example: 'ok' })
	status!: 'ok'

	@ApiProperty({ type: ReadinessChecksDto })
	checks!: ReadinessChecksDto
}
