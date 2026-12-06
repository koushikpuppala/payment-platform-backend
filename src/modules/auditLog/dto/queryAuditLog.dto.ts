import { ApiPropertyOptional } from '@nestjs/swagger'
import { IsEnum, IsIn, IsOptional, IsString, MaxLength } from 'class-validator'
import { DateRangeQueryDto } from '../../../common/dto/dateRangeQuery.dto.js'
import { withDescending } from '../../../common/utils/sort.js'
import { AuditAction } from '../../../generated/prisma/client.js'

/** What the audit log may be sorted by. A leading `-` means descending. */
export const AUDIT_LOG_SORTS = withDescending(['createdAt', 'entity', 'action'] as const)

/** The query string of GET /api/v1/audit-logs, for example `?entity=note&action=UPDATE&sort=-createdAt`. */
export class QueryAuditLogDto extends DateRangeQueryDto {
	@ApiPropertyOptional({ enum: AUDIT_LOG_SORTS, default: '-createdAt' })
	@IsOptional()
	@IsIn(AUDIT_LOG_SORTS)
	sort?: (typeof AUDIT_LOG_SORTS)[number]

	@ApiPropertyOptional({ maxLength: 100, example: 'invoice' })
	@IsOptional()
	@IsString()
	@MaxLength(100)
	entity?: string

	@ApiPropertyOptional({ maxLength: 100 })
	@IsOptional()
	@IsString()
	@MaxLength(100)
	entityId?: string

	@ApiPropertyOptional({ enum: AuditAction, enumName: 'AuditAction' })
	@IsOptional()
	@IsEnum(AuditAction)
	action?: AuditAction

	@ApiPropertyOptional({
		maxLength: 100,
		example: 'user:0192f4b8-2a31-7c4e-8d55-6f1f1b0a7c10',
		description: 'Who made the change, exactly as stored: `user:<id>`, `api-key` or `anonymous`.',
	})
	@IsOptional()
	@IsString()
	@MaxLength(100)
	actor?: string

	@ApiPropertyOptional({
		maxLength: 100,
		description: 'The `x-request-id` of the request that made the change.',
	})
	@IsOptional()
	@IsString()
	@MaxLength(100)
	requestId?: string
}
