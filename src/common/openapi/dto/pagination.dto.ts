import { ApiProperty, ApiSchema } from '@nestjs/swagger'

/** The `pagination` object of every list answer (the `PaginationMeta` schema). */
@ApiSchema({ name: 'PaginationMeta' })
export class PaginationMetaDto {
	@ApiProperty({
		type: 'integer',
		minimum: 1,
		example: 1,
		description: 'The page that was asked for.',
	})
	page!: number

	@ApiProperty({
		type: 'integer',
		minimum: 1,
		maximum: 100,
		example: 20,
		description: 'Rows per page.',
	})
	limit!: number

	@ApiProperty({
		type: 'integer',
		minimum: 0,
		example: 42,
		description: 'Rows that match the filters.',
	})
	total!: number

	@ApiProperty({
		type: 'integer',
		minimum: 1,
		example: 3,
		description: 'Pages in all, never below 1: ceil(total / limit).',
	})
	totalPages!: number
}
