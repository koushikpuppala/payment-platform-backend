import type { AuditAction } from '../generated/prisma/client.js'

/** One change to describe in the audit log. */
export type AuditEntry = {
	action: AuditAction
	/** The kind of thing that changed, such as `note`. */
	entity: string
	entityId: string
	oldData?: unknown
	newData?: unknown
}
