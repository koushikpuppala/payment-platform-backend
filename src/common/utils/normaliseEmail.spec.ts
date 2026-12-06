import { normaliseEmail } from './normaliseEmail.js'

// covers: spec 0005 AC-1, AC-13 (one spelling of an email, stored and counted)
describe('normaliseEmail', () => {
	it.each([
		['Asha@Example.COM', 'asha@example.com'],
		['  asha@example.com  ', 'asha@example.com'],
		['\tASHA@example.com\n', 'asha@example.com'],
		['asha@example.com', 'asha@example.com'],
		['', ''],
	])('turns %j into %j', (input, expected) => {
		expect(normaliseEmail(input)).toBe(expected)
	})

	it('does not touch the inside of the address', () => {
		expect(normaliseEmail('a.b+tag@Sub.Example.com')).toBe('a.b+tag@sub.example.com')
	})
})
