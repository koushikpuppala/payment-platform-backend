import { Module } from '@nestjs/common'
import { OutboxController } from './outbox.controller.js'
import { OutboxService } from './outbox.service.js'
import { OutboxWorker } from './outbox.worker.js'

@Module({
	controllers: [OutboxController],
	providers: [OutboxService, OutboxWorker],
	exports: [OutboxService, OutboxWorker],
})
export class OutboxModule {}
