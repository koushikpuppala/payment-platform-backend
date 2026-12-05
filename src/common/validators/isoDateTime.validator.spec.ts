import { validate } from 'class-validator'
import { IsAfterField } from './isAfterField.validator.js'
import { IsIsoDateTime } from './isoDateTime.validator.js'

class Probe {
	@IsIsoDateTime()
	at?: string
}

class Range {
	from?: string

	@IsAfterField('from')
	to?: unknown
}

const okAt = async (at: unknown) => {
	const probe = Object.assign(new Probe(), { at })

	return (await validate(probe)).length === 0
}

const okRange = async (from: unknown, to: unknown) =>
	(await validate(Object.assign(new Range(), { from, to }))).length === 0

// covers: spec 0003 AC-5 (from and to are ISO 8601 date times that end in Z or carry an offset)
describe('IsIsoDateTime', () => {
	it.each([
		'2026-12-05T10:00:00Z',
		'2026-12-05T10:00:00.123Z',
		'2026-12-05T15:30:00+05:30',
		'2026-12-05T15:30:00-0800',
		'2026-12-05T10:00:00z',
	])('accepts %s', async value => {
		expect(await okAt(value)).toBe(true)
	})

	it.each([
		'2026-12-05T10:00:00',
		'2026-12-05',
		'2026-12-05 10:00:00Z',
		'not a date',
		'2026-13-45T10:00:00Z',
		'',
	])('refuses %j', async value => {
		expect(await okAt(value)).toBe(false)
	})

	it('refuses a number and an object', async () => {
		expect(await okAt(1764928800000)).toBe(false)
		expect(await okAt({})).toBe(false)
	})

	it('names the field in the zone message', async () => {
		const [error] = await validate(Object.assign(new Probe(), { at: '2026-12-05T10:00:00' }))

		expect(Object.values(error?.constraints ?? {})).toContain(
			'at must be an ISO 8601 date time that ends in Z or carries an offset',
		)
	})
})

describe('IsAfterField', () => {
	it('accepts a later instant and compares instants, not text, across offsets', async () => {
		expect(await okRange('2026-12-01T00:00:00Z', '2026-12-02T00:00:00Z')).toBe(true)
		// 05:30+05:30 is 00:00Z, so this `to` is exactly the same instant as `from`
		expect(await okRange('2026-12-01T00:00:00Z', '2026-12-01T05:30:00+05:30')).toBe(false)
	})

	it('refuses an equal instant and an earlier one', async () => {
		expect(await okRange('2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')).toBe(false)
		expect(await okRange('2026-12-02T00:00:00Z', '2026-12-01T00:00:00Z')).toBe(false)
	})

	it('passes when either side is missing, so the other rules report that', async () => {
		expect(await okRange(undefined, '2026-12-01T00:00:00Z')).toBe(true)
		expect(await okRange('2026-12-01T00:00:00Z', undefined)).toBe(true)
	})

	it('passes when either side is not a date, so the format rule reports it once', async () => {
		expect(await okRange('nonsense', '2026-12-01T00:00:00Z')).toBe(true)
		expect(await okRange('2026-12-01T00:00:00Z', 'nonsense')).toBe(true)
	})

	it('says which field must be later than which', async () => {
		const [error] = await validate(
			Object.assign(new Range(), { from: '2026-12-02T00:00:00Z', to: '2026-12-01T00:00:00Z' }),
		)

		expect(error?.property).toBe('to')
		expect(Object.values(error?.constraints ?? {})).toEqual(['to must be later than from'])
	})
})
