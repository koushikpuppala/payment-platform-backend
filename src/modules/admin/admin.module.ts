import { Module } from '@nestjs/common'
import { GatewaysModule } from '../gateways/gateways.module.js'
import { AdminController } from './admin.controller.js'
import { AdminService } from './admin.service.js'

@Module({
	imports: [GatewaysModule],
	controllers: [AdminController],
	providers: [AdminService],
})
export class AdminModule {}
