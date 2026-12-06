import { Module } from '@nestjs/common'
import { GatewaysModule } from '../gateways/gateways.module.js'
import { PaymentModule } from '../payments/payment.module.js'
import { WebhookController } from './webhook.controller.js'
import { WebhookService } from './webhook.service.js'

@Module({
	imports: [GatewaysModule, PaymentModule],
	controllers: [WebhookController],
	providers: [WebhookService],
})
export class WebhookModule {}
