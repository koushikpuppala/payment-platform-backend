import type { AuthUser, UserWithRole } from '../../types/auth.js'

/** The user as the API shows it. Explicit on purpose: a new column never leaks (the hash lives on the same row). */
export const toAuthUser = (user: UserWithRole): AuthUser => ({
	id: user.id,
	email: user.email,
	role: user.role.name,
	name: user.customer?.name ?? null,
	emailVerified: user.emailVerifiedAt !== null,
})
