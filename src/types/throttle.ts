/** The names of the sign in limits (spec 0005 AC-13, and the account recovery ones of spec 0007 child 0002). */
export type AuthLimitName =
	| 'register'
	| 'loginIp'
	| 'loginEmail'
	| 'refresh'
	| 'forgotIp'
	| 'forgotEmail'
	| 'resetIp'
	| 'verifyIp'
	| 'changePasswordIp'

/** How many requests are allowed per window, in milliseconds. */
export type AuthLimit = {
	limit: number
	ttl: number
}
