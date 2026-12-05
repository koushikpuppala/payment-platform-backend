import { Controller, Get, Query } from '@nestjs/common'
import { ApiOperation, ApiTags } from '@nestjs/swagger'
import { Message } from '../../common/decorators/message.decorator.js'
import { ApiPaginatedEnvelope } from '../../common/openapi/decorators/apiEnvelope.decorator.js'
import { ApiStandardErrors } from '../../common/openapi/decorators/apiStandardErrors.decorator.js'
import { AuditLogService } from './auditLog.service.js'
import { AuditLogDto } from './dto/auditLog.dto.js'
import { QueryAuditLogDto } from './dto/queryAuditLog.dto.js'

/**
 * Read only access to the audit log. It sits behind the API key guard like everything else. Before you
 * ship, restrict it to admins: an audit log should not be readable by every caller.
 */
@Controller('audit-logs')
@ApiTags('Audit logs')
export class AuditLogController {
	constructor(private readonly auditLog: AuditLogService) {}

	@Get()
	@Message('Audit logs fetched successfully.')
	@ApiOperation({
		summary: 'List audit log entries',
		description: 'Newest first unless `sort` says otherwise.',
	})
	@ApiPaginatedEnvelope(AuditLogDto)
	@ApiStandardErrors()
	list(@Query() query: QueryAuditLogDto) {
		return this.auditLog.list(query)
	}
}
