import { AppException } from '../errors/appException.js'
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

	it('keeps page and limit from going below 1', () => {
		expect(service.resolve({ page: -4, limit: 0 })).toMatchObject({ page: 1, limit: 1 })
	})

	it('allows the maximum limit and refuses one above it, instead of quietly returning fewer rows', () => {
		expect(service.resolve({ limit: 100 })).toMatchObject({ limit: 100, take: 100 })

		const refuse = () => service.resolve({ limit: 5000 })

		expect(refuse).toThrow(AppException)
		expect(refuse).toThrow(expect.objectContaining({ code: 'VALIDATION_FAILED' }))
	})

	it('builds the pagination numbers', () => {
		expect(service.build(['a'], 41, { page: 1, limit: 20 }).pagination).toEqual({
			page: 1,
			limit: 20,
			total: 41,
			totalPages: 3,
		})
	})

	it('reports one page for an empty result, and keeps the page that was asked for', () => {
		expect(service.build([], 0, { page: 7, limit: 20 }).pagination).toEqual({
			page: 7,
			limit: 20,
			total: 0,
			totalPages: 1,
		})
	})
})
