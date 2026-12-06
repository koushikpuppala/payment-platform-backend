import { ApiPropertyOptional } from '@nestjs/swagger'
import { IsIn, IsOptional } from 'class-validator'
import { PageQueryDto } from '../../../common/dto/pageQuery.dto.js'
import { withDescending } from '../../../common/utils/sort.js'

/** What the user list may be sorted by. A leading `-` means descending. */
export const USER_SORTS = withDescending(['email', 'createdAt'] as const)

/** The query string of GET /api/v1/users, for example `?role=staff&sort=email`. */
export class QueryUserDto extends PageQueryDto {
	@ApiPropertyOptional({ enum: USER_SORTS, default: 'email' })
	@IsOptional()
	@IsIn(USER_SORTS)
	sort?: (typeof USER_SORTS)[number]

	@ApiPropertyOptional({ enum: ['staff', 'admin'] })
	@IsOptional()
	@IsIn(['staff', 'admin'])
	role?: 'staff' | 'admin'
}
