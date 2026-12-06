import { Body, Controller, HttpCode, Post } from '@nestjs/common'
import { ApiOperation, ApiTags } from '@nestjs/swagger'
import { SkipThrottle } from '@nestjs/throttler'
import { AllowAnonymous } from '../../common/decorators/allowAnonymous.decorator.js'
import { AnySignedInUser } from '../../common/decorators/anySignedInUser.decorator.js'
import { AuthThrottle } from '../../common/decorators/authThrottle.decorator.js'
import { CurrentAuth } from '../../common/decorators/currentAuth.decorator.js'
import { Message } from '../../common/decorators/message.decorator.js'
import { ApiNullEnvelope } from '../../common/openapi/decorators/apiEnvelope.decorator.js'
import { ApiStandardErrors } from '../../common/openapi/decorators/apiStandardErrors.decorator.js'
import type { AuthContext } from '../../types/auth.js'
import { AccountService } from './account.service.js'
import {
	ChangePasswordDto,
	ForgotPasswordDto,
	ResetPasswordDto,
	TokenDto,
} from './dto/account.dto.js'

/**
 * Account recovery and session security (spec 0007 child 0002): email verification, forgot and reset password,
 * change password and sign out everywhere. The anonymous routes need the service key but no user.
 */
@Controller('auth')
@ApiTags('Auth')
export class AccountController {
	constructor(private readonly account: AccountService) {}

	@Post('verify-email')
	@HttpCode(200)
	@AllowAnonymous()
	@AuthThrottle('verifyIp')
	@SkipThrottle({ write: true })
	@Message('Email verified successfully.')
	@ApiOperation({
		summary: 'Verify an email address',
		description:
			'Uses the token from the mailed link once. An unknown, used, expired or replaced token answers `TOKEN_INVALID`.',
	})
	@ApiNullEnvelope()
	@ApiStandardErrors({ anonymous: true })
	async verifyEmail(@Body() dto: TokenDto) {
		await this.account.verifyEmail(dto.token)

		return null
	}

	@Post('verify-email/resend')
	@HttpCode(200)
	@AnySignedInUser()
	@SkipThrottle({ write: true })
	@Message('Verification mail sent.')
	@ApiOperation({
		summary: 'Send the verification mail again',
		description:
			'For the signed in user. The older link stops working. At most 3 an hour. An already verified address answers `EMAIL_ALREADY_VERIFIED`.',
	})
	@ApiNullEnvelope()
	@ApiStandardErrors()
	async resend(@CurrentAuth() auth: AuthContext) {
		await this.account.resendVerification(auth)

		return null
	}

	@Post('forgot-password')
	@HttpCode(200)
	@AllowAnonymous()
	@AuthThrottle('forgotIp', 'forgotEmail')
	@SkipThrottle({ write: true })
	@Message('If that address has an account, a mail is on its way.')
	@ApiOperation({
		summary: 'Ask for a password reset mail',
		description:
			'Always answers 200 with the same body, whether or not the address has an account. The mail is sent after the answer.',
	})
	@ApiNullEnvelope()
	@ApiStandardErrors({ anonymous: true })
	forgotPassword(@Body() dto: ForgotPasswordDto) {
		this.account.forgotPassword(dto.email)

		return null
	}

	@Post('reset-password')
	@HttpCode(200)
	@AllowAnonymous()
	@AuthThrottle('resetIp')
	@SkipThrottle({ write: true })
	@Message('Password changed successfully.')
	@ApiOperation({
		summary: 'Choose a new password from a reset link',
		description:
			'Uses the token once, sets the password, clears any lock and ends every session of the user. It does not sign anyone in.',
	})
	@ApiNullEnvelope()
	@ApiStandardErrors({ anonymous: true })
	async resetPassword(@Body() dto: ResetPasswordDto) {
		await this.account.resetPassword(dto)

		return null
	}

	@Post('change-password')
	@HttpCode(200)
	@AnySignedInUser()
	@AuthThrottle('changePasswordIp')
	@SkipThrottle({ write: true })
	@Message('Password changed successfully.')
	@ApiOperation({
		summary: 'Change my password',
		description:
			'Ends every other session and keeps this one. A wrong current password answers `CURRENT_PASSWORD_WRONG` and counts toward the account lock. While the account is locked the answer is `RATE_LIMITED` (429), whatever the password.',
	})
	@ApiNullEnvelope()
	@ApiStandardErrors()
	async changePassword(@CurrentAuth() auth: AuthContext, @Body() dto: ChangePasswordDto) {
		await this.account.changePassword(auth, dto)

		return null
	}

	@Post('logout-all')
	@HttpCode(200)
	@AnySignedInUser()
	@SkipThrottle({ write: true })
	@Message('Signed out of all devices.')
	@ApiOperation({
		summary: 'Sign out of every device',
		description: 'Ends every live session of the user, this one included.',
	})
	@ApiNullEnvelope()
	@ApiStandardErrors()
	async logoutAll(@CurrentAuth() auth: AuthContext) {
		await this.account.logoutAll(auth)

		return null
	}
}
