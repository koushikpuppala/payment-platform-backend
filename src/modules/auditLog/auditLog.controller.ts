import { Controller, Get, Query } from '@nestjs/common'
import { ApiOperation, ApiTags } from '@nestjs/swagger'
import { Message } from '../../common/decorators/message.decorator.js'
import { RequireRole } from '../../common/decorators/requireRole.decorator.js'
import { ApiPaginatedEnvelope } from '../../common/openapi/decorators/apiEnvelope.decorator.js'
import { ApiStandardErrors } from '../../common/openapi/decorators/apiStandardErrors.decorator.js'
import { AuditLogService } from './auditLog.service.js'
import { AuditLogDto } from './dto/auditLog.dto.js'
import { QueryAuditLogDto } from './dto/queryAuditLog.dto.js'

/**
 * Read only access to the audit log. It needs the service key and a signed in admin. The role check is a small
 * stand in: row 10 replaces `@RequireRole('admin')` with the `audit.read` permission.
 */
@Controller('audit-logs')
@ApiTags('Audit logs')
@RequireRole('admin')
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
