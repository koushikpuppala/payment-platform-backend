import { SetMetadata } from '@nestjs/common'

export const ANY_SIGNED_IN_USER_KEY = 'anySignedInUser'

/**
 * Marks a route that any signed in user may call, whatever their role (`GET /auth/me`). It is explicit on
 * purpose: a route that states nothing is refused, so being open to everyone who is signed in must be written down.
 */
export const AnySignedInUser = () => SetMetadata(ANY_SIGNED_IN_USER_KEY, true)
