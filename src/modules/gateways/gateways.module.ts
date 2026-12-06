import { Module } from '@nestjs/common'
import { GatewayRegistry } from './gatewayRegistry.js'

@Module({
	providers: [GatewayRegistry],
	exports: [GatewayRegistry],
})
export class GatewaysModule {}
