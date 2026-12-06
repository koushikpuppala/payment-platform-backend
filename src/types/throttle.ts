/** The names of the four sign in limits (spec 0005 AC-13). */
export type AuthLimitName = 'register' | 'loginIp' | 'loginEmail' | 'refresh'

/** How many requests are allowed per window, in milliseconds. */
export type AuthLimit = {
	limit: number
	ttl: number
}
