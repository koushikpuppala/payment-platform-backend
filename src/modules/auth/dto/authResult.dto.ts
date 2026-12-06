import { ApiProperty, ApiSchema } from '@nestjs/swagger'
import { ApiUuid } from '../../../common/openapi/decorators/apiProperties.decorator.js'

/** The signed in user as the API shows it (the `AuthUser` schema). */
@ApiSchema({ name: 'AuthUser' })
export class AuthUserDto {
	@ApiUuid()
	id!: string

	@ApiProperty({ format: 'email', example: 'asha@example.com' })
	email!: string

	@ApiProperty({
		example: 'customer',
		description: 'The role name: `customer`, `staff` or `admin`.',
	})
	role!: string

	@ApiProperty({
		type: 'string',
		nullable: true,
		example: 'Asha Rao',
		description: 'The customer name, or null for staff and admin, who have no customer record.',
	})
	name!: string | null

	@ApiProperty({
		example: false,
		description:
			'True once the email address was verified. An unverified user can still sign in and pay.',
	})
	emailVerified!: boolean
}

/** The session tokens (the `SessionTokens` schema). Both lifetimes are counted on the backend. */
@ApiSchema({ name: 'SessionTokens' })
export class SessionTokensDto {
	@ApiProperty({
		description:
			'A signed token for `Authorization: Bearer`. Never keep it where browser scripts can read it.',
	})
	accessToken!: string

	@ApiProperty({
		type: 'integer',
		example: 900,
		description: 'Whole seconds from now until the access token expires.',
	})
	accessTokenExpiresIn!: number

	@ApiProperty({
		type: 'string',
		nullable: true,
		description:
			'The single use refresh token. Null only when a refresh arrived twice within the grace window: then the first answer holds the current one.',
	})
	refreshToken!: string | null

	@ApiProperty({
		type: 'integer',
		example: 604800,
		description: 'Whole seconds from now until the session expires if it stays unused.',
	})
	refreshTokenExpiresIn!: number
}

/** The answer of register and sign in (the `AuthResult` schema). */
@ApiSchema({ name: 'AuthResult' })
export class AuthResultDto {
	@ApiProperty({ type: AuthUserDto })
	user!: AuthUserDto

	@ApiProperty({ type: SessionTokensDto })
	tokens!: SessionTokensDto
}
