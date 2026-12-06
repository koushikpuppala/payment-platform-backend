import { ApiPropertyOptional } from '@nestjs/swagger'
import { IsEnum, IsIn, IsOptional } from 'class-validator'
import { PageQueryDto } from '../../../common/dto/pageQuery.dto.js'
import { withDescending } from '../../../common/utils/sort.js'
import { OutboxStatus } from '../../../generated/prisma/client.js'

/** What the job list may be sorted by. A leading `-` means descending. */
export const OUTBOX_SORTS = withDescending(['createdAt', 'availableAt', 'attempts'] as const)

/** The query string of GET /api/v1/outbox. */
export class QueryOutboxDto extends PageQueryDto {
	@ApiPropertyOptional({ enum: OUTBOX_SORTS, default: '-createdAt' })
	@IsOptional()
	@IsIn(OUTBOX_SORTS)
	sort?: (typeof OUTBOX_SORTS)[number]

	@ApiPropertyOptional({ enum: OutboxStatus, enumName: 'OutboxStatus' })
	@IsOptional()
	@IsEnum(OutboxStatus)
	status?: OutboxStatus
}
