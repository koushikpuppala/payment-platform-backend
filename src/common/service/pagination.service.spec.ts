import { PaginationService } from './pagination.service.js'

describe('PaginationService', () => {
	const service = new PaginationService()

	it('defaults to the first page of 20', () => {
		expect(service.resolve({})).toEqual({ page: 1, limit: 20, skip: 0, take: 20 })
	})

	it('computes skip from page and limit', () => {
		expect(service.resolve({ page: 3, limit: 10 })).toEqual({
			page: 3,
			limit: 10,
			skip: 20,
			take: 10,
		})
	})

	it('keeps page and limit inside safe bounds', () => {
		expect(service.resolve({ page: -4, limit: 5000 })).toMatchObject({ page: 1, limit: 100 })
	})

	it('builds the pagination numbers', () => {
		expect(service.build(['a'], 41, { page: 1, limit: 20 }).pagination).toEqual({
			page: 1,
			limit: 20,
			total: 41,
			totalPages: 3,
		})
	})
})
