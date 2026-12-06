import { minMinor, toMoney } from './money.js'

describe('toMoney', () => {
	it('turns a bigint of minor units into an integer amount with its currency', () => {
		expect(toMoney(150000n, 'INR')).toEqual({ amount: 150000, currency: 'INR' })
		expect(toMoney(0n, 'USD')).toEqual({ amount: 0, currency: 'USD' })
		expect(toMoney(-250n, 'USD')).toEqual({ amount: -250, currency: 'USD' })
	})

	it('refuses an amount a JSON number cannot hold exactly', () => {
		expect(() => toMoney(BigInt(Number.MAX_SAFE_INTEGER) + 1n, 'INR')).toThrow(RangeError)
	})
})

describe('minMinor', () => {
	it('returns the smaller amount, and either when they are equal', () => {
		expect(minMinor(5n, 9n)).toBe(5n)
		expect(minMinor(9n, 5n)).toBe(5n)
		expect(minMinor(7n, 7n)).toBe(7n)
	})
})
