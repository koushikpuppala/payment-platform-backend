import { Controller, Get } from '@nestjs/common'
import { ApiOperation, ApiTags } from '@nestjs/swagger'
import { Message } from '../../common/decorators/message.decorator.js'
import { RequirePermission } from '../../common/decorators/requirePermission.decorator.js'
import { ApiEnvelope } from '../../common/openapi/decorators/apiEnvelope.decorator.js'
import { ApiStandardErrors } from '../../common/openapi/decorators/apiStandardErrors.decorator.js'
import { AdminService } from './admin.service.js'
import { AdminOverviewDto } from './dto/adminOverview.dto.js'

/** The admin dashboard numbers. Admin only (`gateways.manage`). */
@Controller('admin')
@ApiTags('Admin')
export class AdminController {
	constructor(private readonly admin: AdminService) {}

	@Get('overview')
	@RequirePermission('gateways.manage')
	@Message('Overview fetched successfully.')
	@ApiOperation({
		summary: 'The admin dashboard',
		description:
			'Payments by status for the last 7 days, every gateway with its health, the 10 most recent failed attempts, and the number of dead background jobs.',
	})
	@ApiEnvelope(AdminOverviewDto)
	@ApiStandardErrors()
	overview() {
		return this.admin.overview()
	}
}
