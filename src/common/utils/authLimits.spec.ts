import { AUTH_LIMITS } from './authLimits.js'

const MINUTE = 60_000

// covers: spec 0005 AC-13 (the four numbers are a security rule: changing one must be a visible, reviewed change)
describe('AUTH_LIMITS', () => {
	it('allows 5 registrations an hour per client IP', () => {
		expect(AUTH_LIMITS.register).toEqual({ limit: 5, ttl: 60 * MINUTE })
	})

	it('allows 10 sign ins per 15 minutes per client IP', () => {
		expect(AUTH_LIMITS.loginIp).toEqual({ limit: 10, ttl: 15 * MINUTE })
	})

	it('allows 10 sign ins per 15 minutes per email', () => {
		expect(AUTH_LIMITS.loginEmail).toEqual({ limit: 10, ttl: 15 * MINUTE })
	})

	it('allows 60 refreshes a minute per client IP, which the global write limit of 30 would have blocked', () => {
		expect(AUTH_LIMITS.refresh).toEqual({ limit: 60, ttl: MINUTE })
		expect(AUTH_LIMITS.refresh.limit).toBeGreaterThan(30)
	})

	it('allows the account recovery limits of spec 0007 child 0002 AC-10', () => {
		expect(AUTH_LIMITS.forgotIp).toEqual({ limit: 5, ttl: 15 * MINUTE })
		expect(AUTH_LIMITS.forgotEmail).toEqual({ limit: 3, ttl: 60 * MINUTE })
		expect(AUTH_LIMITS.resetIp).toEqual({ limit: 10, ttl: 15 * MINUTE })
		expect(AUTH_LIMITS.verifyIp).toEqual({ limit: 20, ttl: 15 * MINUTE })
		expect(AUTH_LIMITS.changePasswordIp).toEqual({ limit: 10, ttl: 15 * MINUTE })
	})

	it('names exactly the limits the @AuthThrottle marker accepts', () => {
		expect(Object.keys(AUTH_LIMITS).sort()).toEqual([
			'changePasswordIp',
			'forgotEmail',
			'forgotIp',
			'loginEmail',
			'loginIp',
			'refresh',
			'register',
			'resetIp',
			'verifyIp',
		])
	})
})
