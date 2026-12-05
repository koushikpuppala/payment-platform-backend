import { toOrderBy, withDescending } from './sort.js'

describe('sort helpers', () => {
	it('lists each field and each field with a leading minus', () => {
		expect(withDescending(['createdAt', 'entity'] as const)).toEqual([
			'createdAt',
			'entity',
			'-createdAt',
			'-entity',
		])
	})

	it('puts id last, in the same direction as the sort', () => {
		expect(toOrderBy('entity', '-createdAt')).toEqual([{ entity: 'asc' }, { id: 'asc' }])
		expect(toOrderBy('-entity', '-createdAt')).toEqual([{ entity: 'desc' }, { id: 'desc' }])
	})

	it('uses the default when no sort is given, and does not repeat id', () => {
		expect(toOrderBy(undefined, '-createdAt')).toEqual([{ createdAt: 'desc' }, { id: 'desc' }])
		expect(toOrderBy('-id', '-createdAt')).toEqual([{ id: 'desc' }])
	})
})
