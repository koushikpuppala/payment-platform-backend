import type { AuditLog } from '../../generated/prisma/client.js'
import type { AuditLogDto } from './dto/auditLog.dto.js'

// A Json column holds any JSON value. This app only ever writes objects into these two.
const asObject = (value: unknown): Record<string, unknown> | null =>
	typeof value === 'object' && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null

/**
 * Row to API shape, field by field. An explicit mapper (not a spread) so a new column never reaches a client
 * by accident, and `userAgent` stays out.
 */
export const toAuditLogDto = (row: AuditLog): AuditLogDto => ({
	id: row.id,
	action: row.action,
	entity: row.entity,
	entityId: row.entityId,
	oldData: asObject(row.oldData),
	newData: asObject(row.newData),
	actor: row.actor,
	ipAddress: row.ipAddress,
	requestId: row.requestId,
	createdAt: row.createdAt.toISOString(),
})
