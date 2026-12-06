import { matchesApiKey } from './apiKey.js'

// covers: spec 0005 AC-14 (the service key check the trust decision and ApiKeyGuard share)
describe('matchesApiKey', () => {
	it('accepts the exact key', () => {
		expect(matchesApiKey('secret-key', 'secret-key')).toBe(true)
	})

	it.each([
		['a key that differs in one character', 'secret-kez'],
		['a key in another letter case', 'SECRET-KEY'],
		['a shorter key', 'secret'],
		['a longer key', 'secret-key-and-more'],
		['an empty key', ''],
		['a key with a trailing space', 'secret-key '],
	])('refuses %s, without throwing on the length difference', (_label, sent) => {
		expect(matchesApiKey(sent, 'secret-key')).toBe(false)
	})

	it('compares bytes, so a look alike multibyte key is not the same key', () => {
		expect(matchesApiKey('sécret-key', 'secret-key')).toBe(false)
	})
})
