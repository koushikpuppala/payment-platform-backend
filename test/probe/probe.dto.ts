import { Type } from 'class-transformer'
import { IsInt, IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator'

export class ProbeDto {
	@IsString()
	@IsNotEmpty()
	@MaxLength(120)
	title!: string
}

/** Query of GET /api/v1/probe. Like the list queries of real features, it takes flat values only. */
export class ProbeQueryDto {
	@IsOptional()
	@Type(() => Number)
	@IsInt()
	page?: number
}
