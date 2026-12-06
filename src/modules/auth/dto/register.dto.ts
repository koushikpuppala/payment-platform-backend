import { ApiProperty, ApiSchema } from '@nestjs/swagger'
import { Transform, type TransformFnParams } from 'class-transformer'
import { IsEmail, IsString, Length, MaxLength } from 'class-validator'
import { IsPasswordLength } from '../../../common/validators/passwordLength.validator.js'
import { normaliseEmail } from '../../../common/utils/normaliseEmail.js'

const trimmed = ({ value }: TransformFnParams) => (typeof value === 'string' ? value.trim() : value)

/** The body of `POST /api/v1/auth/register`. No other field is accepted, so a role can never be sent. */
@ApiSchema({ name: 'RegisterRequest' })
export class RegisterDto {
	@ApiProperty({
		minLength: 1,
		maxLength: 100,
		example: 'Asha Rao',
		description: 'Trimmed before it is stored.',
	})
	@Transform(trimmed)
	@IsString()
	@Length(1, 100)
	name!: string

	@ApiProperty({
		format: 'email',
		maxLength: 254,
		example: 'asha@example.com',
		description: 'Trimmed and lowercased before it is stored or compared.',
	})
	@Transform(({ value }: TransformFnParams) =>
		typeof value === 'string' ? normaliseEmail(value) : value,
	)
	@IsString()
	@IsEmail()
	@MaxLength(254)
	email!: string

	@ApiProperty({
		type: 'string',
		format: 'password',
		minLength: 12,
		maxLength: 128,
		description:
			'12 to 128 characters, counted as Unicode code points. No composition rules. Not trimmed. Normalised to NFKC before it is hashed.',
	})
	@IsString()
	@IsPasswordLength(12, 128)
	password!: string
}
