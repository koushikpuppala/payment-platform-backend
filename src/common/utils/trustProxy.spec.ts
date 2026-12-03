import { parseTrustProxy } from './trustProxy.js'

describe('parseTrustProxy', () => {
	it.each([
		[undefined, false],
		['', false],
		['false', false],
		['true', true],
		['2', 2],
		['loopback, uniquelocal', 'loopback, uniquelocal'],
	])('turns %j into %j', (input, expected) => {
		expect(parseTrustProxy(input)).toBe(expected)
	})
})
