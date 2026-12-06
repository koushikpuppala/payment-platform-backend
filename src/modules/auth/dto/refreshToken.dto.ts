import { ApiProperty, ApiSchema } from '@nestjs/swagger'
import { IsString, Length } from 'class-validator'
import { SessionTokensDto } from './authResult.dto.js'

/** The body of `POST /api/v1/auth/refresh` and `POST /api/v1/auth/logout`. */
@ApiSchema({ name: 'RefreshTokenRequest' })
export class RefreshTokenDto {
	@ApiProperty({
		minLength: 1,
		maxLength: 512,
		description: 'The refresh token from the last register, sign in or refresh answer.',
	})
	@IsString()
	@Length(1, 512)
	refreshToken!: string
}

/** The answer of refresh (the `RefreshResult` schema). */
@ApiSchema({ name: 'RefreshResult' })
export class RefreshResultDto {
	@ApiProperty({ type: SessionTokensDto })
	tokens!: SessionTokensDto
}
