import type { Request, Response } from 'express'
import { createTrustedContextMiddleware } from './trustedContext.middleware.js'

const KEY = 'service-key-123'

const run = (apiKey: string | undefined, headers: Record<string, string | string[]> = {}) => {
	const req = { headers, socket: { remoteAddress: '203.0.113.9' } } as unknown as Request
	const setHeader = vi.fn()
	const next = vi.fn()

	createTrustedContextMiddleware({ apiKey })(req, { setHeader } as unknown as Response, next)

	return { req, setHeader, next }
}

// covers: spec 0005 AC-14 (trust is decided before any guard, from the service key)
describe('createTrustedContextMiddleware', () => {
	describe('with the valid service key', () => {
		const trustedHeaders = (extra: Record<string, string | string[]> = {}) => ({
			'x-api-key': KEY,
			...extra,
		})

		it('is trusted and takes the forwarded address, user agent and request id', () => {
			const { req, setHeader } = run(
				KEY,
				trustedHeaders({
					'x-forwarded-for': '198.51.100.7',
					'x-client-user-agent': 'Browser/1.0',
					'user-agent': 'node-fetch',
					'x-request-id': 'req_ABCDEFGH-12',
				}),
			)

			expect(req.context).toEqual({
				clientIp: '198.51.100.7',
				userAgent: 'Browser/1.0',
				trusted: true,
			})
			expect(req.requestId).toBe('req_ABCDEFGH-12')
			expect(setHeader).toHaveBeenCalledWith('X-Request-Id', 'req_ABCDEFGH-12')
		})

		it('accepts an IPv6 address', () => {
			const { req } = run(KEY, trustedHeaders({ 'x-forwarded-for': '2001:db8::1' }))

			expect(req.context?.clientIp).toBe('2001:db8::1')
		})

		it.each([
			['a list', '198.51.100.7, 10.0.0.1'],
			['a list joined from two headers', ['198.51.100.7', '10.0.0.1']],
			['text that is not an address', 'not-an-ip'],
			['an address with a port', '198.51.100.7:443'],
			['an empty value', ''],
		])('ignores x-forwarded-for that is %s and uses the socket address', (_label, value) => {
			const { req } = run(KEY, trustedHeaders({ 'x-forwarded-for': value }))

			expect(req.context?.clientIp).toBe('203.0.113.9')
		})

		it('falls back to the request own user agent when no forwarded one is sent', () => {
			const { req } = run(KEY, trustedHeaders({ 'user-agent': 'node-fetch' }))

			expect(req.context?.userAgent).toBe('node-fetch')
		})

		it.each([
			['too short', 'abc'],
			['too long', 'a'.repeat(65)],
			['with a newline', 'abcdefgh\nINFO fake line'],
			['with a space', 'abcdefgh ijkl'],
		])('replaces a request id that is %s', (_label, id) => {
			const { req } = run(KEY, trustedHeaders({ 'x-request-id': id }))

			expect(req.requestId).not.toBe(id)
			expect(req.requestId).toMatch(/^[A-Za-z0-9_-]{8,64}$/)
		})
	})

	describe('without the valid service key', () => {
		const forged = {
			'x-forwarded-for': '198.51.100.7',
			'x-client-user-agent': 'Forged/1.0',
			'user-agent': 'Real/2.0',
			'x-request-id': 'forged-request-id',
		}

		it.each([
			['no key', {}],
			// Built from the real key, so the file holds no key shaped string for the secret scan to flag.
			['a wrong key', { 'x-api-key': KEY.toUpperCase() }],
			['a key of another length', { 'x-api-key': 'x' }],
		])('with %s it ignores every forwarded header', (_label, keyHeader) => {
			const { req } = run(KEY, { ...forged, ...keyHeader })

			expect(req.context).toEqual({
				clientIp: '203.0.113.9',
				userAgent: 'Real/2.0',
				trusted: false,
			})
			expect(req.requestId).not.toBe('forged-request-id')
		})
	})

	describe('with no service key configured (local development)', () => {
		it('trusts the request, as ApiKeyGuard lets it through', () => {
			const { req } = run(undefined, { 'x-forwarded-for': '198.51.100.7' })

			expect(req.context).toMatchObject({ clientIp: '198.51.100.7', trusted: true })
		})
	})

	it('always sets the start time, the response header and calls next', () => {
		const { req, setHeader, next } = run(KEY)

		expect(typeof req.startTime).toBe('number')
		expect(setHeader).toHaveBeenCalledWith('X-Request-Id', req.requestId)
		expect(next).toHaveBeenCalledOnce()
	})
})
