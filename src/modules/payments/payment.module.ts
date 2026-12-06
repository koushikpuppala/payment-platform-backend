import { Module } from '@nestjs/common'
import { OutboxModule } from '../outbox/outbox.module.js'
import { AuditLogModule } from '../auditLog/auditLog.module.js'
import { GatewaysModule } from '../gateways/gateways.module.js'
import { PaymentController } from './payment.controller.js'
import { PaymentProcessingService } from './paymentProcessing.service.js'
import { ReconcileScheduler } from './reconcile.scheduler.js'
import { ReconcileService } from './reconcile.service.js'
import { PaymentSearchService } from './paymentSearch.service.js'
import { PaymentService } from './payment.service.js'

@Module({
	imports: [AuditLogModule, GatewaysModule, OutboxModule],
	controllers: [PaymentController],
	providers: [
		PaymentService,
		PaymentProcessingService,
		PaymentSearchService,
		ReconcileService,
		ReconcileScheduler,
	],
	exports: [PaymentService, PaymentProcessingService, ReconcileService, ReconcileScheduler],
})
export class PaymentModule {}
