import { plainToInstance } from 'class-transformer'
import { validate } from 'class-validator'
import { DateRangeQueryDto } from './dateRangeQuery.dto.js'

const messages = async (query: Record<string, string>) =>
	(await validate(plainToInstance(DateRangeQueryDto, query))).map(error => ({
		field: error.property,
		message: Object.values(error.constraints ?? {})[0],
	}))

describe('DateRangeQueryDto', () => {
	it('accepts a range with Z or an offset', async () => {
		expect(
			await messages({ from: '2026-12-01T00:00:00Z', to: '2026-12-02T05:30:00+05:30' }),
		).toEqual([])
	})

	it('refuses a date time with no zone', async () => {
		expect(await messages({ from: '2026-12-01T00:00:00' })).toEqual([
			expect.objectContaining({ field: 'from' }),
		])
	})

	it('refuses from at or after to, on the field `to`', async () => {
		const same = '2026-12-01T00:00:00Z'

		expect(await messages({ from: same, to: same })).toEqual([
			{ field: 'to', message: 'to must be later than from' },
		])
		expect(await messages({ from: '2026-12-02T00:00:00Z', to: same })).toHaveLength(1)
	})

	it('refuses a limit above 100 on the field `limit`', async () => {
		expect(await messages({ limit: '500' })).toEqual([
			{ field: 'limit', message: 'limit must not be greater than 100' },
		])
	})
})
