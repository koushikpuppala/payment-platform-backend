import { SetMetadata } from '@nestjs/common'

export const ALLOW_ANONYMOUS_KEY = 'allowAnonymous'

/**
 * Marks a route (or a whole controller) as open to visitors who are not signed in: the service key is still
 * required, but no user is. Used by register, sign in, refresh and sign out.
 *
 * Not the same as `@Public()`, which needs no service key at all (health, webhooks). Both skip the user check.
 */
export const AllowAnonymous = () => SetMetadata(ALLOW_ANONYMOUS_KEY, true)
