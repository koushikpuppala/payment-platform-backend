import { SetMetadata } from '@nestjs/common'
import type { AuthLimitName } from '../../types/throttle.js'

export const AUTH_THROTTLE_KEY = 'authThrottle'

/**
 * Turns on the named sign in limits for a route (spec 0005 AC-13): `@AuthThrottle('loginIp', 'loginEmail')`.
 * The limits are declared once in `ThrottlerModule` and skip every route that does not carry the matching name.
 */
export const AuthThrottle = (...names: AuthLimitName[]) => SetMetadata(AUTH_THROTTLE_KEY, names)
