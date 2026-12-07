import { ApiProperty, ApiPropertyOptional, ApiSchema } from '@nestjs/swagger'
import { Type } from 'class-transformer'
import {
	ArrayMaxSize,
	IsArray,
	IsDateString,
	IsEnum,
	IsIn,
	IsInt,
	IsOptional,
	IsString,
	IsUUID,
	Matches,
	Max,
	MaxLength,
	Min,
	MinLength,
	ValidateNested,
} from 'class-validator'
import { PageQueryDto } from '../../../common/dto/pageQuery.dto.js'
import { withDescending } from '../../../common/utils/sort.js'
import { ApiDateTime, ApiUuid } from '../../../common/openapi/decorators/apiProperties.decorator.js'
import { EvidenceKind, MaterialKind, SubmissionOutcome } from '../../../generated/prisma/client.js'

/** A device the engineer installed. */
@ApiSchema({ name: 'SubmissionDevice' })
export class SubmissionDeviceDto {
	@ApiProperty({ example: 'ONT-1', maxLength: 64 })
	@IsString()
	@MinLength(1)
	@MaxLength(64)
	sku!: string

	@ApiProperty({
		example: 'SN-0001',
		maxLength: 128,
		description: 'Installed at one place at a time.',
	})
	@IsString()
	@MinLength(1)
	@MaxLength(128)
	serialNumber!: string
}

/** A quantity of material the engineer used. */
@ApiSchema({ name: 'SubmissionMaterial' })
export class SubmissionMaterialDto {
	@ApiProperty({ example: 'CABLE-CAT6', maxLength: 64 })
	@IsString()
	@MinLength(1)
	@MaxLength(64)
	sku!: string

	@ApiProperty({ type: 'integer', minimum: 1, maximum: 100000, example: 30 })
	@IsInt()
	@Min(1)
	@Max(100000)
	quantity!: number
}

/** A file already uploaded to private storage. */
@ApiSchema({ name: 'SubmissionEvidence' })
export class SubmissionEvidenceDto {
	@ApiProperty({ enum: EvidenceKind, enumName: 'EvidenceKind' })
	@IsEnum(EvidenceKind)
	kind!: EvidenceKind

	@ApiProperty({
		example: 'jobs/0192f4b8-2a31-7c4e-8d55-6f1f1b0a7c10/a1.jpg',
		maxLength: 300,
		description: 'Must start with `jobs/<job id>/`.',
	})
	@IsString()
	@MinLength(1)
	@MaxLength(300)
	storageKey!: string

	@ApiProperty({
		example: 'a'.repeat(64),
		description: 'SHA-256 of the file, 64 lowercase hex characters.',
	})
	@Matches(/^[0-9a-f]{64}$/)
	sha256!: string
}

/** The body of `POST /api/v1/installation-jobs/{id}/submissions`: one completion, safe to send again. */
@ApiSchema({ name: 'CreateJobSubmissionRequest' })
export class CreateJobSubmissionDto {
	@ApiUuid({
		description: 'Made once by the device for this completion and reused on every retry.',
	})
	@IsUUID()
	clientSubmissionId!: string

	@ApiProperty({ type: 'integer', minimum: 1, description: 'The job version the device loaded.' })
	@IsInt()
	@Min(1)
	@Max(2_000_000_000)
	baseVersion!: number

	@ApiProperty({
		type: 'string',
		format: 'date-time',
		description: 'The device clock. Informational only.',
	})
	@IsDateString()
	completedOnDeviceAt!: string

	@ApiProperty({ type: () => [SubmissionDeviceDto], maxItems: 50 })
	@IsArray()
	@ArrayMaxSize(50)
	@ValidateNested({ each: true })
	@Type(() => SubmissionDeviceDto)
	devices!: SubmissionDeviceDto[]

	@ApiProperty({ type: () => [SubmissionMaterialDto], maxItems: 50 })
	@IsArray()
	@ArrayMaxSize(50)
	@ValidateNested({ each: true })
	@Type(() => SubmissionMaterialDto)
	materials!: SubmissionMaterialDto[]

	@ApiProperty({ type: () => [SubmissionEvidenceDto], maxItems: 50 })
	@IsArray()
	@ArrayMaxSize(50)
	@ValidateNested({ each: true })
	@Type(() => SubmissionEvidenceDto)
	evidence!: SubmissionEvidenceDto[]

	@ApiPropertyOptional({ maxLength: 2000 })
	@IsOptional()
	@IsString()
	@MaxLength(2000)
	notes?: string
}

/** The answer of a completion: what happened to it. */
@ApiSchema({ name: 'JobSubmissionResult' })
export class JobSubmissionResultDto {
	@ApiUuid()
	submissionId!: string

	@ApiProperty({ enum: SubmissionOutcome, enumName: 'SubmissionOutcome' })
	status!: SubmissionOutcome

	@ApiProperty({ enum: ['pending', 'assigned', 'completed', 'cancelled'] })
	jobStatus!: string

	@ApiProperty({
		type: 'string',
		nullable: true,
		description: 'Why it is held, when `status` is `needs_review`.',
	})
	reason!: string | null

	@ApiProperty({
		type: 'boolean',
		description: 'True when this is the stored answer of an earlier request.',
	})
	replayed!: boolean
}

/** A submission with what it reports (the `JobSubmission` schema), for the office. */
@ApiSchema({ name: 'JobSubmission' })
export class JobSubmissionDto {
	@ApiUuid()
	id!: string

	@ApiUuid()
	jobId!: string

	@ApiUuid()
	clientSubmissionId!: string

	@ApiUuid()
	engineerId!: string

	@ApiProperty({ type: 'integer' })
	baseVersion!: number

	@ApiProperty({ enum: SubmissionOutcome, enumName: 'SubmissionOutcome' })
	outcome!: SubmissionOutcome

	@ApiProperty({ type: 'string', nullable: true })
	conflictReason!: string | null

	@ApiDateTime()
	completedOnDeviceAt!: string

	@ApiDateTime()
	receivedAt!: string

	@ApiUuid({ nullable: true })
	resolvedBy!: string | null

	@ApiDateTime({ nullable: true })
	resolvedAt!: string | null

	@ApiProperty({ type: 'string', nullable: true })
	resolutionNote!: string | null

	@ApiProperty({ type: 'string', nullable: true })
	notes!: string | null

	@ApiProperty({ type: () => [JobMaterialDto] })
	materials!: JobMaterialDto[]

	@ApiProperty({ type: () => [JobEvidenceDto] })
	evidence!: JobEvidenceDto[]
}

/** One reported device or material. */
@ApiSchema({ name: 'JobMaterial' })
export class JobMaterialDto {
	@ApiProperty({ enum: MaterialKind, enumName: 'MaterialKind' })
	kind!: MaterialKind

	@ApiProperty()
	sku!: string

	@ApiProperty({ type: 'string', nullable: true })
	serialNumber!: string | null

	@ApiProperty({ type: 'integer' })
	quantity!: number

	@ApiProperty({ type: 'boolean', description: 'True once the submission was accepted.' })
	installed!: boolean
}

/** One reported file. */
@ApiSchema({ name: 'JobEvidence' })
export class JobEvidenceDto {
	@ApiProperty({ enum: EvidenceKind, enumName: 'EvidenceKind' })
	kind!: EvidenceKind

	@ApiProperty()
	storageKey!: string

	@ApiProperty()
	sha256!: string
}

/** The body of `POST /api/v1/installation-jobs/{id}/submissions/{submissionId}/resolve`. */
@ApiSchema({ name: 'ResolveJobSubmissionRequest' })
export class ResolveJobSubmissionDto {
	@ApiProperty({ enum: ['accept', 'reject'] })
	@IsIn(['accept', 'reject'])
	decision!: 'accept' | 'reject'

	@ApiProperty({ minLength: 3, maxLength: 500 })
	@IsString()
	@MinLength(3)
	@MaxLength(500)
	note!: string
}

export const SUBMISSION_SORTS = withDescending(['receivedAt'] as const)

/** The query string of GET /api/v1/installation-jobs/{id}/submissions. */
export class QueryJobSubmissionDto extends PageQueryDto {
	@ApiPropertyOptional({ enum: SUBMISSION_SORTS, default: '-receivedAt' })
	@IsOptional()
	@IsIn(SUBMISSION_SORTS)
	sort?: (typeof SUBMISSION_SORTS)[number]
}
