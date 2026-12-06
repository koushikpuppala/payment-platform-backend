import { SetMetadata } from '@nestjs/common'

export const REQUIRED_ROLES_KEY = 'requiredRoles'

/**
 * Limits a route to users with one of these role names. A small stand in until row 10 adds permissions
 * (`audit.read` and the like): `@RequireRole('admin')`. The check lives in `AccessTokenGuard`.
 */
export const RequireRole = (...roles: string[]) => SetMetadata(REQUIRED_ROLES_KEY, roles)
