import type { AuthLimit, AuthLimitName } from '../../types/throttle.js'

const MINUTE = 60_000

/**
 * The sign in limits (spec 0005 AC-13): how many requests, per how long. Fixed on purpose, not settings: they are
 * a security rule, and a deployment that wants other numbers changes them here and reviews the change.
 * `register` and `loginIp` and `refresh` count per client IP, `loginEmail` per email address.
 */
export const AUTH_LIMITS: Record<AuthLimitName, AuthLimit> = {
	register: { limit: 5, ttl: 60 * MINUTE },
	loginIp: { limit: 10, ttl: 15 * MINUTE },
	loginEmail: { limit: 10, ttl: 15 * MINUTE },
	refresh: { limit: 60, ttl: MINUTE },
}
