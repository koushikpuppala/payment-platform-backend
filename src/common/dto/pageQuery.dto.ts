import { ApiPropertyOptional } from '@nestjs/swagger'
import { Type } from 'class-transformer'
import { IsInt, IsOptional, Max, Min } from 'class-validator'
import { DEFAULT_PAGE_LIMIT, MAX_PAGE_LIMIT } from '../service/pagination.constants.js'

/**
 * `page` and `limit`, the paging of every list (spec 0003, AC-5). A list's query DTO extends this and adds
 * its own `sort` (a const allowlist) and flat filters.
 */
export class PageQueryDto {
	@ApiPropertyOptional({
		type: 'integer',
		minimum: 1,
		default: 1,
		description: 'Which page, from 1.',
	})
	@IsOptional()
	@Type(() => Number)
	@IsInt()
	@Min(1)
	page?: number

	@ApiPropertyOptional({
		type: 'integer',
		minimum: 1,
		maximum: MAX_PAGE_LIMIT,
		default: DEFAULT_PAGE_LIMIT,
		description: 'Rows per page. Above the maximum is refused with 400, never clamped.',
	})
	@IsOptional()
	@Type(() => Number)
	@IsInt()
	@Min(1)
	@Max(MAX_PAGE_LIMIT)
	limit?: number
}
