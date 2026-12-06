import { Module } from '@nestjs/common'
import { AuditLogModule } from '../auditLog/auditLog.module.js'
import { GatewaysModule } from '../gateways/gateways.module.js'
import { PaymentController } from './payment.controller.js'
import { PaymentProcessingService } from './paymentProcessing.service.js'
import { PaymentService } from './payment.service.js'

@Module({
	imports: [AuditLogModule, GatewaysModule],
	controllers: [PaymentController],
	providers: [PaymentService, PaymentProcessingService],
	exports: [PaymentService, PaymentProcessingService],
})
export class PaymentModule {}
