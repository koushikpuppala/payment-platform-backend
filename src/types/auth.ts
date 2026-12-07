/** The claims of an access token. `iat` and `exp` are whole seconds since 1970, written from the `Clock`. */
export type AccessTokenClaims = {
	/** The user id. */
	sub: string
	/** The session id. */
	sid: string
	iat: number
	exp: number
}

/** A signed access token and how many seconds it lives, counted on the backend. */
export type IssuedAccessToken = {
	token: string
	expiresIn: number
}

/** A new refresh token and the SHA 256 hash that is the only form stored in the database. */
export type IssuedRefreshToken = {
	token: string
	hash: string
}

/** The user as the API shows it. `name` is null for staff and admin, who have no customer row. */
export type AuthUser = {
	id: string
	email: string
	role: string
	name: string | null
	/** True once the address was verified from the mailed link (spec 0007 child 0002). */
	emailVerified: boolean
}

/** Who is making a signed in request: set on `req.auth` by `AccessTokenGuard`. The role comes from the database. */
export type AuthContext = {
	userId: string
	role: string
	sessionId: string
	/** The permission keys of the role, read from the database on this request (never from the token). */
	permissions: string[]
}

/** One of the permission keys (spec 0006 child 0004). */
export type PermissionKey =
	| 'invoices.read'
	| 'payments.create'
	| 'payments.read'
	| 'payments.reconcile'
	| 'refunds.create'
	| 'gateways.manage'
	| 'users.manage'
	| 'branches.manage'
	| 'audit.read'
	| 'jobs.read'
	| 'jobs.complete'
	| 'jobs.manage'

/** What a sign in, register or refresh hands back. `refreshToken` is null only in the grace answer of AC-9. */
export type SessionTokens = {
	accessToken: string
	/** Whole seconds from now, counted on the backend. */
	accessTokenExpiresIn: number
	refreshToken: string | null
	/** Whole seconds from now until the session's idle expiry, counted on the backend. */
	refreshTokenExpiresIn: number
}

/** A session row just created: its id, its idle expiry, and the one time readable refresh token. */
export type CreatedSession = {
	id: string
	expiresAt: Date
	refreshToken: string
}

/** The answer of register and sign in. */
export type AuthResult = {
	user: AuthUser
	tokens: SessionTokens
}

/** The user columns every auth answer needs, with the role name and the customer name joined in. */
export type UserWithRole = {
	id: string
	email: string
	role: { name: string }
	customer: { name: string } | null
	emailVerifiedAt: Date | null
}

/** A session as far as signing its tokens needs it. `refreshToken` is null when no new one is handed out. */
export type SessionToIssue = {
	id: string
	expiresAt: Date
	refreshToken: string | null
}

/** A session and its user as far as a refresh needs them. */
export type SessionForRefresh = {
	id: string
	userId: string
	createdAt: Date
	expiresAt: Date
	revokedAt: Date | null
	rotatedAt: Date | null
	user: { status: 'ACTIVE' | 'SUSPENDED' }
}

/** The answer of refresh. */
export type RefreshResult = {
	tokens: SessionTokens
}

/** The rows a caller may see: their own customer, their branches, or everything (`{}`). `id in []` matches nothing. */
export type ScopeFilter =
	| { customerId?: string; branchId?: { in: string[] } }
	| { id: { in: string[] } }

/** What counting a wrong password did: nothing (the account was already locked), counted, or counted and locked. */
export type LockResult = {
	counted: boolean
	locked: boolean
}

/** What the lock statement returns for the user it counted: the new count, and the lock when this very statement set it. */
export type LockRow = {
	attempts: number
	locked_until: Date | null
}
