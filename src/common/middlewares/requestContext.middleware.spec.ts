import type { Request, Response } from 'express'
import { requestContextStorage } from '../context/requestContext.js'
import { RequestContextMiddleware } from './requestContext.middleware.js'

const run = (req: object) => {
	let seen: unknown

	new RequestContextMiddleware().use(req as Request, {} as Response, () => {
		seen = requestContextStorage.getStore()
	})

	return seen
}

// covers: spec 0005 AC-14 (the audit actor IP and the logs read the trusted context, not a raw header)
describe('RequestContextMiddleware', () => {
	it('stores the request id, and the client address and user agent that the trust middleware decided', () => {
		expect(
			run({
				requestId: 'req-1',
				context: { clientIp: '198.51.100.7', userAgent: 'Browser/1.0', trusted: true },
			}),
		).toEqual({ requestId: 'req-1', ip: '198.51.100.7', userAgent: 'Browser/1.0' })
	})

	it('never reads x-forwarded-for itself: a header on the request changes nothing', () => {
		const stored = run({
			requestId: 'req-2',
			headers: { 'x-forwarded-for': '203.0.113.99', 'user-agent': 'Forged/9' },
			context: { clientIp: '10.0.0.1', userAgent: 'Real/1', trusted: false },
		})

		expect(stored).toEqual({ requestId: 'req-2', ip: '10.0.0.1', userAgent: 'Real/1' })
	})

	it('falls back to empty text when the trust middleware did not run, instead of crashing', () => {
		expect(run({ requestId: 'req-3' })).toEqual({ requestId: 'req-3', ip: '', userAgent: '' })
	})

	it('keeps the store for the rest of the request and not after it', () => {
		run({ requestId: 'req-4', context: { clientIp: '1.1.1.1', userAgent: 'x', trusted: true } })

		expect(requestContextStorage.getStore()).toBeUndefined()
	})
})
