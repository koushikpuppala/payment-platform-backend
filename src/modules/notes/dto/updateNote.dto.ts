import { IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator'

/** The body of PATCH /api/v1/notes/:id. Both fields are optional: send only what changes. */
export class UpdateNoteDto {
	@IsOptional()
	@IsString()
	@IsNotEmpty()
	@MaxLength(120)
	title?: string

	@IsOptional()
	@IsString()
	@MaxLength(5000)
	content?: string
}
