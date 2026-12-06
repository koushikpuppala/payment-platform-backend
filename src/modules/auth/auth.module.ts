import { Module } from '@nestjs/common'
import { AuthCoreModule } from '../../common/auth/authCore.module.js'
import { AuditLogModule } from '../auditLog/auditLog.module.js'
import { MailModule } from '../mail/mail.module.js'
import { AccountController } from './account.controller.js'
import { AccountService } from './account.service.js'
import { AuthController } from './auth.controller.js'
import { AuthService } from './auth.service.js'
import { LoginLockService } from './loginLock.service.js'
import { PasswordService } from './password.service.js'
import { SessionService } from './session.service.js'
import { TokenLinkService } from './tokenLink.service.js'

@Module({
	imports: [AuthCoreModule, AuditLogModule, MailModule],
	controllers: [AuthController, AccountController],
	providers: [
		AuthService,
		AccountService,
		PasswordService,
		SessionService,
		TokenLinkService,
		LoginLockService,
	],
	exports: [SessionService, PasswordService, TokenLinkService],
})
export class AuthModule {}
