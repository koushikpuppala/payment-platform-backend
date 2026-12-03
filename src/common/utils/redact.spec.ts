import { redact } from './redact.js'

describe('redact', () => {
	it('hides sensitive keys at any depth', () => {
		expect(
			redact({ user: 'ada', password: 'x', nested: { apiKey: 'y', list: [{ token: 'z' }] } }),
		).toEqual({
			user: 'ada',
			password: '[REDACTED]',
			nested: { apiKey: '[REDACTED]', list: [{ token: '[REDACTED]' }] },
		})
	})

	it('leaves plain values alone', () => {
		expect(redact('text')).toBe('text')
		expect(redact(null)).toBeNull()
	})

	it('keeps dates, so a logged row does not lose its timestamps', () => {
		const when = new Date('2026-12-03T12:00:00.000Z')

		const copy = redact({ id: 1, createdAt: when, nested: { updatedAt: when } }) as {
			createdAt: Date
			nested: { updatedAt: Date }
		}

		expect(copy.createdAt).toBe(when)
		expect(JSON.stringify(copy)).toContain('2026-12-03T12:00:00.000Z')
		expect(copy.nested.updatedAt).toBe(when)
	})
})
