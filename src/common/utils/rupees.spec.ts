import { fromRupees, toRupeeString } from './rupees.js'

describe('toRupeeString', () => {
	it.each([
		[80_000n, '800.00'],
		[5n, '0.05'],
		[0n, '0.00'],
		[123_456_789n, '1234567.89'],
	])('turns %s paise into %s', (minor, text) => {
		expect(toRupeeString(minor)).toBe(text)
	})
})

describe('fromRupees', () => {
	it.each([
		[800, 80_000n],
		['800.5', 80_050n],
		['800.50', 80_050n],
		['0.05', 5n],
		[0, 0n],
	])('turns %s into %s paise', (value, minor) => {
		expect(fromRupees(value)).toBe(minor)
	})

	it.each([undefined, '', '-1', '1.234', '1e3', 'abc', '1,000'])('refuses %s', value => {
		expect(fromRupees(value)).toBeNull()
	})
})
