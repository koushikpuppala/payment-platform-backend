import { ApiPropertyOptional } from '@nestjs/swagger'
import { IsOptional } from 'class-validator'
import { IsAfterField } from '../validators/isAfterField.validator.js'
import { IsIsoDateTime } from '../validators/isoDateTime.validator.js'
import { PageQueryDto } from './pageQuery.dto.js'

/**
 * Paging plus a `from` and `to` filter. `from` is inclusive and `to` is exclusive, so two neighbouring ranges
 * never count a row twice. A list that filters by time extends this.
 */
export class DateRangeQueryDto extends PageQueryDto {
	@ApiPropertyOptional({
		type: 'string',
		format: 'date-time',
		description: 'Start of the range, inclusive. ISO 8601 with Z or an offset.',
	})
	@IsOptional()
	@IsIsoDateTime()
	from?: string

	@ApiPropertyOptional({
		type: 'string',
		format: 'date-time',
		description: 'End of the range, exclusive. Must be later than `from`.',
	})
	@IsOptional()
	@IsIsoDateTime()
	@IsAfterField('from')
	to?: string
}
