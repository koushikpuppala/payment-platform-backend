import { Module } from '@nestjs/common'
import { AuditLogModule } from '../auditLog/auditLog.module.js'
import { GatewayController } from './gateway.controller.js'
import { GatewayService } from './gateway.service.js'
import { GatewayHealthService } from './gatewayHealth.service.js'
import { RoutingService } from './routing.service.js'
import { GatewayRegistry } from './gatewayRegistry.js'

@Module({
	imports: [AuditLogModule],
	controllers: [GatewayController],
	providers: [GatewayRegistry, GatewayService, RoutingService, GatewayHealthService],
	exports: [GatewayRegistry, RoutingService, GatewayHealthService, GatewayService],
})
export class GatewaysModule {}
