import { Module, type OnModuleInit } from '@nestjs/common'
import { AuditLogModule } from '../auditLog/auditLog.module.js'
import { GatewaysModule } from '../gateways/gateways.module.js'
import { OutboxModule } from '../outbox/outbox.module.js'
import { OutboxService } from '../outbox/outbox.service.js'
import { PaymentModule } from '../payments/payment.module.js'
import { RefundController } from './refund.controller.js'
import { REFUND_JOB, RefundService } from './refund.service.js'

@Module({
	imports: [AuditLogModule, GatewaysModule, OutboxModule, PaymentModule],
	controllers: [RefundController],
	providers: [RefundService],
	exports: [RefundService],
})
export class RefundModule implements OnModuleInit {
	constructor(
		private readonly outbox: OutboxService,
		private readonly refunds: RefundService,
	) {}

	// The job type is always handled here, so a refund job queued by another instance still runs.
	onModuleInit() {
		this.outbox.register(REFUND_JOB, async event => {
			await this.refunds.sendToProvider(event.aggregateId)
		})
	}
}
