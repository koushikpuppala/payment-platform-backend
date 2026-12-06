import { SetMetadata } from '@nestjs/common'
import type { PermissionKey } from '../../types/auth.js'

export const REQUIRED_PERMISSION_KEY = 'requiredPermission'

/**
 * Limits a route to roles that hold this permission key (spec 0006 child 0004):
 * `@RequirePermission('gateways.manage')`. A signed in caller without it gets 403. `PermissionGuard` checks it
 * against the grants read from the database on that request, never against the token.
 */
export const RequirePermission = (key: PermissionKey) => SetMetadata(REQUIRED_PERMISSION_KEY, key)
