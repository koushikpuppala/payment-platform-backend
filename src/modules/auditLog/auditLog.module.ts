import { Module } from '@nestjs/common'
import { AuditLogController } from './auditLog.controller.js'
import { AuditLogService } from './auditLog.service.js'

@Module({
	controllers: [AuditLogController],
	providers: [AuditLogService],
	exports: [AuditLogService],
})
export class AuditLogModule {}
