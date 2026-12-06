// Prisma errors carry a `code`. These helpers turn the codes we care about into plain questions.
// All codes: https://www.prisma.io/docs/orm/reference/error-reference

const UNAVAILABLE_CODES = new Set([
	'P1001',
	'P1002',
	'P1008',
	'P1017',
	'ECONNREFUSED',
	'ECONNRESET',
])

const codeOf = (error: unknown): string | undefined =>
	typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : undefined

/** True when update or delete found no row with that id (P2025). */
export const isNotFoundError = (error: unknown): boolean => codeOf(error) === 'P2025'

/** True when the database cannot be reached, so the API should answer 503 instead of 500. */
export const isDatabaseUnavailableError = (error: unknown): boolean =>
	UNAVAILABLE_CODES.has(codeOf(error) ?? '')

/** True when an insert or update broke a unique key (Prisma code P2002). The database decides races, not a read. */
export const isUniqueViolation = (error: unknown): boolean => codeOf(error) === 'P2002'
