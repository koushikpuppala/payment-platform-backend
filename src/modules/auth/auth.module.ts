import { Module } from '@nestjs/common'
import { AuthCoreModule } from '../../common/auth/authCore.module.js'
import { AuditLogModule } from '../auditLog/auditLog.module.js'
import { AuthController } from './auth.controller.js'
import { AuthService } from './auth.service.js'
import { PasswordService } from './password.service.js'
import { SessionService } from './session.service.js'

@Module({
	imports: [AuthCoreModule, AuditLogModule],
	controllers: [AuthController],
	providers: [AuthService, PasswordService, SessionService],
	exports: [SessionService, PasswordService],
})
export class AuthModule {}
