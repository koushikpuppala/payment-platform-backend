import { Module } from '@nestjs/common'
import { AuditLogModule } from '../auditLog/auditLog.module.js'
import { InstallationJobController } from './installationJob.controller.js'
import { InstallationJobService } from './installationJob.service.js'
import { JobSubmissionService } from './jobSubmission.service.js'

@Module({
	imports: [AuditLogModule],
	controllers: [InstallationJobController],
	providers: [InstallationJobService, JobSubmissionService],
})
export class InstallationJobModule {}
