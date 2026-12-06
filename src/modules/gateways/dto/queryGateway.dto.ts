import { ApiPropertyOptional } from '@nestjs/swagger'
import { IsIn, IsOptional } from 'class-validator'
import { PageQueryDto } from '../../../common/dto/pageQuery.dto.js'
import { withDescending } from '../../../common/utils/sort.js'

/** What the gateway list may be sorted by. A leading `-` means descending. */
export const GATEWAY_SORTS = withDescending(['gateway', 'weight'] as const)

/** The query string of GET /api/v1/gateways. */
export class QueryGatewayDto extends PageQueryDto {
	@ApiPropertyOptional({ enum: GATEWAY_SORTS, default: 'gateway' })
	@IsOptional()
	@IsIn(GATEWAY_SORTS)
	sort?: (typeof GATEWAY_SORTS)[number]
}
