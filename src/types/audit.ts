import type { AuditAction } from '../generated/prisma/client.js'

/** One change to describe in the audit log. */
export type AuditEntry = {
	action: AuditAction
	/** The kind of thing that changed, such as `note`. */
	entity: string
	entityId: string
	oldData?: unknown
	newData?: unknown
	/**
	 * Who did it, when the request context cannot say: `user:<id>` for a sign in or reset (no signed in user yet), or
	 * `anonymous`. Replaces the context actor in both the stored row and the audit file line (spec 0007 child 0001).
	 */
	actor?: string
}
