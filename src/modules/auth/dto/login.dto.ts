import { ApiProperty, ApiSchema } from '@nestjs/swagger'
import { Transform, type TransformFnParams } from 'class-transformer'
import { IsString, MaxLength } from 'class-validator'
import { IsPasswordLength } from '../../../common/validators/passwordLength.validator.js'
import { normaliseEmail } from '../../../common/utils/normaliseEmail.js'

/** The body of `POST /api/v1/auth/login`. */
@ApiSchema({ name: 'LoginRequest' })
export class LoginDto {
	@ApiProperty({ format: 'email', maxLength: 254, example: 'asha@example.com' })
	@Transform(({ value }: TransformFnParams) =>
		typeof value === 'string' ? normaliseEmail(value) : value,
	)
	@IsString()
	@MaxLength(254)
	email!: string

	@ApiProperty({
		type: 'string',
		format: 'password',
		minLength: 1,
		maxLength: 128,
		description:
			'1 to 128 characters. The 12 character minimum is a register rule only, so an older, shorter password can still sign in.',
	})
	@IsString()
	@IsPasswordLength(1, 128)
	password!: string
}
