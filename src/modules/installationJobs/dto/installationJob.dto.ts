import { ApiProperty, ApiPropertyOptional, ApiSchema } from '@nestjs/swagger'
import { Transform, type TransformFnParams } from 'class-transformer'
import {
	IsBoolean,
	IsDateString,
	IsEnum,
	IsIn,
	IsInt,
	IsOptional,
	IsString,
	IsUUID,
	Max,
	MaxLength,
	Min,
	MinLength,
} from 'class-validator'
import { PageQueryDto } from '../../../common/dto/pageQuery.dto.js'
import { ApiDateTime, ApiUuid } from '../../../common/openapi/decorators/apiProperties.decorator.js'
import { withDescending } from '../../../common/utils/sort.js'
import { JobStatus } from '../../../generated/prisma/client.js'

/** An installation job (the `InstallationJob` schema). `version` is what an app sends back as `version` or `baseVersion`. */
@ApiSchema({ name: 'InstallationJob' })
export class InstallationJobDto {
	@ApiUuid()
	id!: string

	@ApiUuid()
	serviceReferenceId!: string

	@ApiUuid()
	customerId!: string

	@ApiUuid()
	branchId!: string

	@ApiUuid({ nullable: true })
	engineerId!: string | null

	@ApiProperty({ enum: JobStatus, enumName: 'JobStatus' })
	status!: JobStatus

	@ApiDateTime({ nullable: true })
	scheduledFor!: string | null

	@ApiProperty({ type: 'string', nullable: true, example: 'Second floor, call before arriving' })
	notes!: string | null

	@ApiProperty({
		type: 'integer',
		minimum: 1,
		description:
			'Goes up by one on every office change. Send it back with a change or a completion.',
	})
	version!: number

	@ApiDateTime({ nullable: true })
	completedAt!: string | null

	@ApiDateTime({ nullable: true })
	cancelledAt!: string | null

	@ApiProperty({ type: 'string', nullable: true, example: 'Customer moved away' })
	cancelReason!: string | null

	@ApiDateTime()
	createdAt!: string

	@ApiDateTime()
	updatedAt!: string
}

/** The body of `POST /api/v1/installation-jobs`. */
@ApiSchema({ name: 'CreateInstallationJobRequest' })
export class CreateInstallationJobDto {
	@ApiUuid({ description: 'The customer service this visit installs.' })
	@IsUUID()
	serviceReferenceId!: string

	@ApiUuid({
		description: 'The branch that runs the visit. Staff may use only their own branches.',
	})
	@IsUUID()
	branchId!: string

	@ApiPropertyOptional({ type: 'string', format: 'date-time' })
	@IsOptional()
	@IsDateString()
	scheduledFor?: string

	@ApiPropertyOptional({ maxLength: 2000 })
	@IsOptional()
	@IsString()
	@MaxLength(2000)
	notes?: string
}

/** Every office change carries the version the caller saw. */
class VersionedDto {
	@ApiProperty({ type: 'integer', minimum: 1, description: 'The job version you last saw.' })
	@IsInt()
	@Min(1)
	@Max(2_000_000_000)
	version!: number
}

/** The body of `POST /api/v1/installation-jobs/{id}/assign`. */
@ApiSchema({ name: 'AssignInstallationJobRequest' })
export class AssignInstallationJobDto extends VersionedDto {
	@ApiUuid({ description: 'A staff user of the same branch.' })
	@IsUUID()
	engineerId!: string
}

/** The body of `PATCH /api/v1/installation-jobs/{id}`. */
@ApiSchema({ name: 'UpdateInstallationJobRequest' })
export class UpdateInstallationJobDto extends VersionedDto {
	@ApiPropertyOptional({ type: 'string', format: 'date-time' })
	@IsOptional()
	@IsDateString()
	scheduledFor?: string

	@ApiPropertyOptional({ maxLength: 2000 })
	@IsOptional()
	@IsString()
	@MaxLength(2000)
	notes?: string
}

/** The body of `POST /api/v1/installation-jobs/{id}/cancel`. */
@ApiSchema({ name: 'CancelInstallationJobRequest' })
export class CancelInstallationJobDto extends VersionedDto {
	@ApiProperty({ minLength: 3, maxLength: 500 })
	@IsString()
	@MinLength(3)
	@MaxLength(500)
	reason!: string
}

export const JOB_SORTS = withDescending(['scheduledFor', 'createdAt', 'status'] as const)

/** The query string of GET /api/v1/installation-jobs. */
export class QueryInstallationJobDto extends PageQueryDto {
	@ApiPropertyOptional({ enum: JOB_SORTS, default: 'scheduledFor' })
	@IsOptional()
	@IsIn(JOB_SORTS)
	sort?: (typeof JOB_SORTS)[number]

	@ApiPropertyOptional({ enum: JobStatus, enumName: 'JobStatus' })
	@IsOptional()
	@IsEnum(JobStatus)
	status?: JobStatus

	@ApiPropertyOptional({ format: 'uuid' })
	@IsOptional()
	@IsUUID()
	engineerId?: string

	@ApiPropertyOptional({
		format: 'uuid',
		description: 'Admin only: staff are limited to their own branches anyway.',
	})
	@IsOptional()
	@IsUUID()
	branchId?: string

	@ApiPropertyOptional({
		type: 'boolean',
		description: 'Only jobs that have a held submission waiting for an office decision.',
	})
	@IsOptional()
	@Transform(({ value }: TransformFnParams) =>
		value === 'true' ? true : value === 'false' ? false : value,
	)
	@IsBoolean()
	needsReview?: boolean
}
