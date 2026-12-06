import { Module } from '@nestjs/common'
import { AuditLogModule } from '../auditLog/auditLog.module.js'
import { BranchController } from './branch.controller.js'
import { BranchService } from './branch.service.js'

@Module({
	imports: [AuditLogModule],
	controllers: [BranchController],
	providers: [BranchService],
	exports: [BranchService],
})
export class BranchModule {}
