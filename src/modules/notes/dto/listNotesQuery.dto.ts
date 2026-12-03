import { Type } from 'class-transformer'
import { IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator'

/** The query string of GET /api/v1/notes, for example `?page=2&limit=10&search=hello`. */
export class ListNotesQueryDto {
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
	search?: string
}
