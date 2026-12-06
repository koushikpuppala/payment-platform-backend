import { PasswordService } from './password.service.js'

// covers: spec 0005 AC-4 (dummy check), AC-5 (Argon2id with the fixed cost)
describe('PasswordService', () => {
	const service = new PasswordService()

	it('stores an Argon2id PHC string with 19 MiB, 2 passes and 1 lane', async () => {
		const stored = await service.hash('correct horse battery staple')

		expect(stored).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/)
		expect(stored).not.toContain('correct horse')
	})

	it('salts every hash, so the same password gives two different strings', async () => {
		const [a, b] = await Promise.all([
			service.hash('same password 123'),
			service.hash('same password 123'),
		])

		expect(a).not.toBe(b)
	})

	it('accepts the right password and refuses a wrong one', async () => {
		const stored = await service.hash('correct horse battery staple')

		await expect(service.verify(stored, 'correct horse battery staple')).resolves.toBe(true)
		await expect(service.verify(stored, 'correct horse battery stapl')).resolves.toBe(false)
		await expect(service.verify(stored, '')).resolves.toBe(false)
	})

	it('matches the same text typed in a compatible form (NFKC), such as full width letters', async () => {
		const stored = await service.hash('password-ｐａｓｓ-12345')

		await expect(service.verify(stored, 'password-pass-12345')).resolves.toBe(true)
	})

	it('treats a damaged stored hash as a mismatch, never as an error', async () => {
		await expect(service.verify('not a hash', 'whatever')).resolves.toBe(false)
		await expect(service.verify('', 'whatever')).resolves.toBe(false)
	})

	it('spends real hashing time on the dummy check, so an unknown email is not faster', async () => {
		const started = performance.now()

		await expect(service.verifyDummy('anything at all')).resolves.toBe(false)

		// A rejected malformed hash would return in well under a millisecond. A real Argon2id check does not.
		expect(performance.now() - started).toBeGreaterThan(5)
	})
})
