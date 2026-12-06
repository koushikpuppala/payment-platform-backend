import { ApiProperty, ApiSchema } from '@nestjs/swagger'
import { Transform, type TransformFnParams } from 'class-transformer'
import { IsString, MaxLength } from 'class-validator'
import { normaliseEmail } from '../../../common/utils/normaliseEmail.js'
import { IsPasswordLength } from '../../../common/validators/passwordLength.validator.js'

/**
 * A mailed token. Checked only as a string of reasonable length, so a malformed token answers `TOKEN_INVALID`, the same
 * as a wrong one, and not `VALIDATION_FAILED`.
 */
@ApiSchema({ name: 'TokenRequest' })
export class TokenDto {
	@ApiProperty({ maxLength: 200, description: 'The token from the mailed link. It works once.' })
	@IsString()
	@MaxLength(200)
	token!: string
}

/** The body of `POST /api/v1/auth/forgot-password`. */
@ApiSchema({ name: 'ForgotPasswordRequest' })
export class ForgotPasswordDto {
	@ApiProperty({ format: 'email', maxLength: 254, example: 'asha@example.com' })
	@Transform(({ value }: TransformFnParams) =>
		typeof value === 'string' ? normaliseEmail(value) : value,
	)
	@IsString()
	@MaxLength(254)
	email!: string
}

/** The body of `POST /api/v1/auth/reset-password`. */
@ApiSchema({ name: 'ResetPasswordRequest' })
export class ResetPasswordDto extends TokenDto {
	@ApiProperty({
		type: 'string',
		format: 'password',
		minLength: 12,
		maxLength: 128,
		description: '12 to 128 characters, counted as Unicode code points. Not trimmed.',
	})
	@IsString()
	@IsPasswordLength(12, 128)
	password!: string
}

/** The body of `POST /api/v1/auth/change-password`. */
@ApiSchema({ name: 'ChangePasswordRequest' })
export class ChangePasswordDto {
	@ApiProperty({ type: 'string', format: 'password', minLength: 1, maxLength: 128 })
	@IsString()
	@IsPasswordLength(1, 128)
	currentPassword!: string

	@ApiProperty({
		type: 'string',
		format: 'password',
		minLength: 12,
		maxLength: 128,
		description: '12 to 128 characters. It must differ from the current password.',
	})
	@IsString()
	@IsPasswordLength(12, 128)
	newPassword!: string
}
