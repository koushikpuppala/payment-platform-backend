import { codeForStatus, ERROR_CODES } from './errorCodes.js'

describe('error code registry', () => {
	it('maps each general status to its code, and that code back to the same status', () => {
		for (const status of [400, 401, 403, 404, 409, 413, 415, 422, 429, 500, 503])
			expect(ERROR_CODES[codeForStatus(status)].status).toBe(status)
	})

	it('falls back to BAD_REQUEST for an unmapped 4xx and INTERNAL_ERROR for an unmapped 5xx', () => {
		expect(codeForStatus(405)).toBe('BAD_REQUEST')
		expect(codeForStatus(406)).toBe('BAD_REQUEST')
		expect(codeForStatus(502)).toBe('INTERNAL_ERROR')
	})

	// covers: spec 0005 AC-2, AC-4, AC-8 (the sign in codes and the one status each is always answered with)
	it.each([
		['INVALID_CREDENTIALS', 401],
		['INVALID_REFRESH_TOKEN', 401],
		['ACCOUNT_SUSPENDED', 403],
		['EMAIL_TAKEN', 409],
	] as const)('answers %s with %i', (code, status) => {
		expect(ERROR_CODES[code].status).toBe(status)
	})

	it('keeps the sign in codes apart from the general ones, so a client can tell a wrong password from no sign in at all', () => {
		expect(codeForStatus(401)).toBe('UNAUTHORIZED')
		expect(ERROR_CODES.INVALID_CREDENTIALS.status).toBe(ERROR_CODES.UNAUTHORIZED.status)
		expect('INVALID_CREDENTIALS' in ERROR_CODES && 'UNAUTHORIZED' in ERROR_CODES).toBe(true)
	})
})
