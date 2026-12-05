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
})
