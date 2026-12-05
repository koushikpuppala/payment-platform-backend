import { serializeOpenApiDocument, sortKeys } from './sortKeys.js'

// covers: spec 0003 AC-2 (byte stable openapi.json)
describe('sortKeys', () => {
	it('puts the keys of an object in code unit order', () => {
		expect(Object.keys(sortKeys({ b: 1, a: 2, B: 3 }))).toEqual(['B', 'a', 'b'])
	})

	it('sorts nested objects, including objects inside arrays', () => {
		const sorted = sortKeys({ z: { y: 1, x: 2 }, list: [{ d: 1, c: 2 }] })

		expect(Object.keys(sorted.z)).toEqual(['x', 'y'])
		expect(Object.keys(sorted.list[0] as object)).toEqual(['c', 'd'])
	})

	it('keeps the order of an array, because parameters and tags are in declaration order on purpose', () => {
		expect(sortKeys({ tags: ['Health', 'Audit logs', 'Admin'] }).tags).toEqual([
			'Health',
			'Audit logs',
			'Admin',
		])
	})

	it('returns primitives and null unchanged', () => {
		expect(sortKeys('text')).toBe('text')
		expect(sortKeys(7)).toBe(7)
		expect(sortKeys(null)).toBeNull()
		expect(sortKeys(false)).toBe(false)
	})

	it('does not change the object it was given', () => {
		const input = { b: 1, a: 2 }

		sortKeys(input)

		expect(Object.keys(input)).toEqual(['b', 'a'])
	})

	it('gives the same text for two objects with the same content in a different key order', () => {
		const first = serializeOpenApiDocument(sortKeys({ a: 1, b: { d: 1, c: 2 } }))
		const second = serializeOpenApiDocument(sortKeys({ b: { c: 2, d: 1 }, a: 1 }))

		expect(first).toBe(second)
	})
})

describe('serializeOpenApiDocument', () => {
	it('indents with tabs and ends with one newline', () => {
		expect(serializeOpenApiDocument({ a: { b: 1 } })).toBe('{\n\t"a": {\n\t\t"b": 1\n\t}\n}\n')
	})
})
