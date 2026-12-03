import { Module } from '@nestjs/common'
import { AuditLogModule } from '../auditLog/auditLog.module.js'
import { NotesController } from './notes.controller.js'
import { NotesService } from './notes.service.js'

/** A feature module: one folder with its controller, service, module and dto/. Copy this folder for a new feature. */
@Module({
	imports: [AuditLogModule],
	controllers: [NotesController],
	providers: [NotesService],
})
export class NotesModule {}
