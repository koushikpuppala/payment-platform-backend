import { Controller, Get, Query } from '@nestjs/common'
import { Message } from '../../common/decorators/message.decorator.js'
import { AuditLogService } from './auditLog.service.js'
import { QueryAuditLogDto } from './dto/queryAuditLog.dto.js'

/**
 * Read only access to the audit log. It sits behind the API key guard like everything else. Before you
 * ship, restrict it to admins: an audit log should not be readable by every caller.
 */
@Controller('audit-logs')
export class AuditLogController {
	constructor(private readonly auditLog: AuditLogService) {}

	@Get()
	@Message('Audit logs fetched successfully.')
	list(@Query() query: QueryAuditLogDto) {
		return this.auditLog.list(query)
	}
}
