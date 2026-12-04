import { Module } from '@nestjs/common'
import { AuditLogModule } from '../../src/modules/auditLog/auditLog.module.js'
import { ProbeController } from './probe.controller.js'
import { ProbeService } from './probe.service.js'

/** Test only: mounted by `createApp()` in test/app.ts, never imported by the real app. */
@Module({ imports: [AuditLogModule], controllers: [ProbeController], providers: [ProbeService] })
export class ProbeModule {}
