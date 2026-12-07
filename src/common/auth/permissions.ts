import type { PermissionKey } from '../../types/auth.js'

/**
 * The permission keys and who holds them (spec 0006 child 0004, the umbrella matrix). This list is seeded into
 * `permissions` and `role_permissions`, and `PermissionGuard` reads the grants from the database on every request.
 * A new key needs a new line here and a seed run.
 */
export const PERMISSION_KEYS = [
	'invoices.read',
	'payments.create',
	'payments.read',
	'payments.reconcile',
	'refunds.create',
	'gateways.manage',
	'users.manage',
	'branches.manage',
	'audit.read',
	'jobs.read',
	'jobs.complete',
	'jobs.manage',
] as const satisfies readonly PermissionKey[]

/**
 * Which role holds which keys. Only a customer pays an invoice, so `payments.create` is theirs alone. `staff` handles
 * payments and refunds and nothing about setup. `admin` holds everything else.
 */
export const ROLE_GRANTS: Record<'customer' | 'staff' | 'admin', readonly PermissionKey[]> = {
	customer: ['invoices.read', 'payments.create', 'payments.read'],
	staff: [
		'invoices.read',
		'payments.read',
		'payments.reconcile',
		'refunds.create',
		'jobs.read',
		'jobs.complete',
		'jobs.manage',
	],
	admin: PERMISSION_KEYS.filter(key => key !== 'payments.create'),
}
