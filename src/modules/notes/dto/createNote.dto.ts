import { IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator'

/** The body of POST /api/v1/notes. ValidationPipe rejects anything that does not match, with a 400. */
export class CreateNoteDto {
	@IsString()
	@IsNotEmpty()
	@MaxLength(120)
	title!: string

	@IsOptional()
	@IsString()
	@MaxLength(5000)
	content?: string
}
