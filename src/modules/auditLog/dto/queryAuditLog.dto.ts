import { Type } from 'class-transformer'
import { IsEnum, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator'
import { AuditAction } from '../../../generated/prisma/client.js'

/** The query string of GET /api/v1/audit-logs, for example `?entity=note&action=UPDATE&page=2`. */
export class QueryAuditLogDto {
	@IsOptional()
	@Type(() => Number)
	@IsInt()
	@Min(1)
	page?: number

	@IsOptional()
	@Type(() => Number)
	@IsInt()
	@Min(1)
	@Max(100)
	limit?: number

	@IsOptional()
	@IsString()
	@MaxLength(100)
	entity?: string

	@IsOptional()
	@IsString()
	@MaxLength(100)
	entityId?: string

	@IsOptional()
	@IsEnum(AuditAction)
	action?: AuditAction

	@IsOptional()
	@IsString()
	@MaxLength(100)
	requestId?: string
}
