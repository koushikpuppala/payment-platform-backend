import { ApiPropertyOptional } from '@nestjs/swagger'
import { Transform, type TransformFnParams } from 'class-transformer'
import { IsBoolean, IsIn, IsOptional } from 'class-validator'
import { PageQueryDto } from '../../../common/dto/pageQuery.dto.js'
import { withDescending } from '../../../common/utils/sort.js'

/** What the branch list may be sorted by. A leading `-` means descending. */
export const BRANCH_SORTS = withDescending(['code', 'name', 'createdAt'] as const)

// A query string value is text: only the words true and false mean anything.
const toBoolean = ({ value }: TransformFnParams) =>
	value === 'true' ? true : value === 'false' ? false : value

/** The query string of GET /api/v1/branches, for example `?active=true&sort=code`. */
export class QueryBranchDto extends PageQueryDto {
	@ApiPropertyOptional({ enum: BRANCH_SORTS, default: 'code' })
	@IsOptional()
	@IsIn(BRANCH_SORTS)
	sort?: (typeof BRANCH_SORTS)[number]

	@ApiPropertyOptional({
		type: 'boolean',
		description: 'Only active or only inactive branches. Default: all.',
	})
	@IsOptional()
	@Transform(toBoolean)
	@IsBoolean()
	active?: boolean
}
