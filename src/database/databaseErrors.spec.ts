import { isDatabaseUnavailableError, isNotFoundError, isUniqueViolation } from './databaseErrors.js'

describe('database errors', () => {
	it('recognises a missing row', () => {
		expect(isNotFoundError({ code: 'P2025' })).toBe(true)
		expect(isNotFoundError({ code: 'P2002' })).toBe(false)
		expect(isNotFoundError(new Error('plain'))).toBe(false)
	})

	it('recognises an unreachable database', () => {
		expect(isDatabaseUnavailableError({ code: 'P1001' })).toBe(true)
		expect(isDatabaseUnavailableError({ code: 'ECONNREFUSED' })).toBe(true)
		expect(isDatabaseUnavailableError({ code: 'P2025' })).toBe(false)
	})

	it('recognises a broken unique key', () => {
		expect(isUniqueViolation({ code: 'P2002' })).toBe(true)
		expect(isUniqueViolation({ code: 'P2025' })).toBe(false)
		expect(isUniqueViolation(null)).toBe(false)
	})
})
