import { Module } from '@nestjs/common'
import { GatewayController } from './gateway.controller.js'
import { GatewayService } from './gateway.service.js'
import { GatewayRegistry } from './gatewayRegistry.js'

@Module({
	controllers: [GatewayController],
	providers: [GatewayRegistry, GatewayService],
	exports: [GatewayRegistry],
})
export class GatewaysModule {}
