import { Body, Controller, Get, HttpCode, Post } from '@nestjs/common'
import { SkipThrottle } from '@nestjs/throttler'
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger'
import { AuthThrottle } from '../../common/decorators/authThrottle.decorator.js'
import { AnySignedInUser } from '../../common/decorators/anySignedInUser.decorator.js'
import { AllowAnonymous } from '../../common/decorators/allowAnonymous.decorator.js'
import { CurrentAuth } from '../../common/decorators/currentAuth.decorator.js'
import { Message } from '../../common/decorators/message.decorator.js'
import { ReqContext } from '../../common/decorators/requestContext.decorator.js'
import {
	ApiEnvelope,
	ApiNullEnvelope,
} from '../../common/openapi/decorators/apiEnvelope.decorator.js'
import { ApiStandardErrors } from '../../common/openapi/decorators/apiStandardErrors.decorator.js'
import { ErrorResponseDto } from '../../common/openapi/dto/errorResponse.dto.js'
import type { AuthContext } from '../../types/auth.js'
import type { RequestInfo } from '../../types/request.js'
import { AuthService } from './auth.service.js'
import { AuthResultDto, AuthUserDto } from './dto/authResult.dto.js'
import { LoginDto } from './dto/login.dto.js'
import { RefreshResultDto, RefreshTokenDto } from './dto/refreshToken.dto.js'
import { RegisterDto } from './dto/register.dto.js'

/**
 * Sign in for customers, staff and admin. The four routes marked `@AllowAnonymous()` need the service key but no
 * user. Spec 0005.
 */
@Controller('auth')
@ApiTags('Auth')
export class AuthController {
	constructor(private readonly auth: AuthService) {}

	@Post('register')
	@AllowAnonymous()
	@AuthThrottle('register')
	@SkipThrottle({ write: true })
	@Message('Registered successfully.')
	@ApiOperation({
		summary: 'Register a customer',
		description:
			'Creates a customer account and signs it in. Only the `customer` role can be created here.',
	})
	@ApiEnvelope(AuthResultDto, 201)
	@ApiResponse({
		status: 409,
		description: 'The email is already registered (`EMAIL_TAKEN`).',
		type: ErrorResponseDto,
	})
	@ApiStandardErrors({ anonymous: true })
	register(@Body() dto: RegisterDto, @ReqContext() info: RequestInfo) {
		return this.auth.register(dto, info)
	}

	@Post('login')
	@HttpCode(200)
	@AllowAnonymous()
	@AuthThrottle('loginIp', 'loginEmail')
	@SkipThrottle({ write: true })
	@Message('Signed in successfully.')
	@ApiOperation({
		summary: 'Sign in',
		description:
			'Works for every role. A wrong password and an unknown email give the same `INVALID_CREDENTIALS` answer.',
	})
	@ApiEnvelope(AuthResultDto)
	@ApiStandardErrors({ anonymous: true })
	login(@Body() dto: LoginDto, @ReqContext() info: RequestInfo) {
		return this.auth.login(dto, info)
	}

	@Post('refresh')
	@HttpCode(200)
	@AllowAnonymous()
	@AuthThrottle('refresh')
	@SkipThrottle({ write: true })
	@Message('Session refreshed successfully.')
	@ApiOperation({
		summary: 'Swap a refresh token for new tokens',
		description:
			'A refresh token works once. Sent a second time within the grace window it returns a new access token and `refreshToken: null`. Later it ends that session. Unknown, expired, revoked and reused tokens all answer `INVALID_REFRESH_TOKEN`.',
	})
	@ApiEnvelope(RefreshResultDto)
	@ApiStandardErrors({ anonymous: true })
	refresh(@Body() dto: RefreshTokenDto) {
		return this.auth.refresh(dto.refreshToken)
	}

	@Post('logout')
	@HttpCode(200)
	@AllowAnonymous()
	// Only the default limit: a person who signs out is never the one being guessed at.
	@SkipThrottle({ write: true })
	@Message('Signed out successfully.')
	@ApiOperation({
		summary: 'Sign out',
		description:
			'Ends the session of the refresh token. Always answers 200, even for an unknown or already ended token. The access token of that session stops working at once.',
	})
	@ApiNullEnvelope()
	@ApiStandardErrors({ anonymous: true })
	async logout(@Body() dto: RefreshTokenDto) {
		await this.auth.logout(dto.refreshToken)

		return null
	}

	@Get('me')
	@AnySignedInUser()
	@Message('Current user fetched successfully.')
	@ApiOperation({ summary: 'The signed in user' })
	@ApiEnvelope(AuthUserDto)
	@ApiStandardErrors()
	me(@CurrentAuth() auth: AuthContext) {
		return this.auth.me(auth)
	}
}
