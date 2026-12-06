import { ApiProperty, ApiPropertyOptional, ApiSchema } from '@nestjs/swagger'
import { Transform, type TransformFnParams } from 'class-transformer'
import { IsBoolean, IsOptional, IsString, Length, Matches } from 'class-validator'
import { ApiDateTime, ApiUuid } from '../../../common/openapi/decorators/apiProperties.decorator.js'

const trimmed = ({ value }: TransformFnParams) => (typeof value === 'string' ? value.trim() : value)

/** A branch (the `Branch` schema). */
@ApiSchema({ name: 'Branch' })
export class BranchDto {
	@ApiUuid()
	id!: string

	@ApiProperty({
		example: 'MAIN',
		description: 'Unique, 2 to 16 characters of A-Z, 0-9 and _. Never changes.',
	})
	code!: string

	@ApiProperty({ example: 'Main branch' })
	name!: string

	@ApiProperty({
		example: true,
		description: 'An inactive branch takes no new staff assignments. Its records stay visible.',
	})
	active!: boolean

	@ApiDateTime()
	createdAt!: string
}

/** The body of `POST /api/v1/branches`. */
@ApiSchema({ name: 'CreateBranchRequest' })
export class CreateBranchDto {
	@ApiProperty({ minLength: 2, maxLength: 16, pattern: '^[A-Z0-9_]{2,16}$', example: 'MAIN' })
	@IsString()
	@Matches(/^[A-Z0-9_]{2,16}$/, { message: 'code must be 2 to 16 characters of A-Z, 0-9 and _' })
	code!: string

	@ApiProperty({ minLength: 1, maxLength: 100, example: 'Main branch' })
	@Transform(trimmed)
	@IsString()
	@Length(1, 100)
	name!: string
}

/** The body of `PATCH /api/v1/branches/:id`. The code is not here: it never changes. */
@ApiSchema({ name: 'UpdateBranchRequest' })
export class UpdateBranchDto {
	@ApiPropertyOptional({ minLength: 1, maxLength: 100 })
	@IsOptional()
	@Transform(trimmed)
	@IsString()
	@Length(1, 100)
	name?: string

	@ApiPropertyOptional()
	@IsOptional()
	@IsBoolean()
	active?: boolean
}
