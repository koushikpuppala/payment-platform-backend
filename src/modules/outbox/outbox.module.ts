import { Module } from '@nestjs/common'
import { AuditLogModule } from '../auditLog/auditLog.module.js'
import { OutboxController } from './outbox.controller.js'
import { OutboxService } from './outbox.service.js'
import { OutboxWorker } from './outbox.worker.js'

@Module({
	imports: [AuditLogModule],
	controllers: [OutboxController],
	providers: [OutboxService, OutboxWorker],
	exports: [OutboxService, OutboxWorker],
})
export class OutboxModule {}
