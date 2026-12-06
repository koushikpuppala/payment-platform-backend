import { Clock } from './clock.js'

// covers: spec 0005 AC-6, AC-8 (one injectable source of "now" for every time rule)
describe('Clock', () => {
	it('answers the current time as a Date', () => {
		const before = Date.now()
		const now = new Clock().now()

		expect(now).toBeInstanceOf(Date)
		expect(now.getTime()).toBeGreaterThanOrEqual(before)
		expect(now.getTime()).toBeLessThanOrEqual(Date.now())
	})

	it('answers a new Date each call, so one caller changing it cannot move time for another', () => {
		const clock = new Clock()
		const first = clock.now()

		first.setFullYear(1999)

		expect(clock.now().getFullYear()).toBeGreaterThan(2000)
	})

	it('follows a faked system time, which is how a test moves it', () => {
		vi.useFakeTimers()
		vi.setSystemTime(new Date('2030-01-02T03:04:05.000Z'))

		try {
			expect(new Clock().now().toISOString()).toBe('2030-01-02T03:04:05.000Z')
		} finally {
			vi.useRealTimers()
		}
	})
})
