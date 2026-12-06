import { validate } from 'class-validator'
import { codePointLength, IsPasswordLength } from './passwordLength.validator.js'

class Register {
	@IsPasswordLength(12, 128)
	password!: unknown
}

class SignIn {
	@IsPasswordLength(1, 128)
	password!: unknown
}

const errorsFor = async <T extends { password: unknown }>(Type: new () => T, password: unknown) => {
	const target = new Type()

	target.password = password

	return validate(target)
}

// covers: spec 0005 AC-1, AC-4 (length counts Unicode code points on the raw input, in both repos the same way)
describe('codePointLength', () => {
	it.each([
		['abc', 3],
		['', 0],
		['é', 1],
		['😀', 1],
		['😀'.repeat(12), 12],
		['a😀b', 3],
		['👨‍👩‍👧', 5],
	])('counts %j as %i', (value, expected) => {
		expect(codePointLength(value)).toBe(expected)
	})
})

describe('IsPasswordLength', () => {
	it.each([
		['11 characters', 'a'.repeat(11)],
		['6 emoji, which are 12 UTF-16 units', '😀'.repeat(6)],
		['129 characters', 'a'.repeat(129)],
		['an empty string', ''],
	])('refuses %s at register', async (_label, password) => {
		const errors = await errorsFor(Register, password)

		expect(errors).toHaveLength(1)
		expect(Object.values(errors[0]?.constraints ?? {})[0]).toBe(
			'password must be between 12 and 128 characters',
		)
	})

	it.each([
		['12 characters', 'a'.repeat(12)],
		['128 characters', 'a'.repeat(128)],
		['12 emoji, which are 24 UTF-16 units', '😀'.repeat(12)],
		['128 emoji', '😀'.repeat(128)],
		['12 spaces: there are no composition rules', ' '.repeat(12)],
	])('accepts %s at register', async (_label, password) => {
		expect(await errorsFor(Register, password)).toEqual([])
	})

	it.each([
		['a number', 123456789012],
		['null', null],
		['undefined', undefined],
		['an array of characters', ['a', 'b']],
		['an object', { length: 20 }],
	])('refuses %s, which is not text', async (_label, password) => {
		expect(await errorsFor(Register, password)).toHaveLength(1)
	})

	it('accepts 1 to 128 characters at sign in, where the 12 character minimum is not a rule', async () => {
		expect(await errorsFor(SignIn, 'a')).toEqual([])
		expect(await errorsFor(SignIn, 'a'.repeat(128))).toEqual([])
		expect(await errorsFor(SignIn, '')).toHaveLength(1)
		expect(await errorsFor(SignIn, 'a'.repeat(129))).toHaveLength(1)
	})

	it('does not trim: spaces count as characters', async () => {
		expect(await errorsFor(Register, `${' '.repeat(6)}abcdef`)).toEqual([])
	})
})
