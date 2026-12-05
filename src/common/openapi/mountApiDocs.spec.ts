import type { NextFunction, Request, Response } from 'express'
import { byPath, isDocsRequest } from './mountApiDocs.js'

// covers: spec 0003 AC-1 (the relaxed Content Security Policy applies to /api/docs only)
describe('isDocsRequest', () => {
	it.each(['/api/docs', '/api/docs/', '/api/docs/openapi.json', '/api/docs/swagger-ui.css'])(
		'is true for %s',
		path => {
			expect(isDocsRequest(path)).toBe(true)
		},
	)

	it.each([
		'/',
		'/api',
		'/api/health',
		'/api/v1/audit-logs',
		'/api/docsx',
		'/api/docs-private',
		'/api/v1/api/docs',
		'/API/DOCS',
	])('is false for %s, so it keeps the strict policy', path => {
		expect(isDocsRequest(path)).toBe(false)
	})
})

describe('byPath', () => {
	const run = (path: string) => {
		const docs = vi.fn()
		const strict = vi.fn()
		const next = vi.fn() as unknown as NextFunction

		byPath(docs, strict)({ path } as Request, {} as Response, next)

		return { docs, strict }
	}

	it('uses the relaxed middleware for the docs and nothing else', () => {
		const { docs, strict } = run('/api/docs/openapi.json')

		expect(docs).toHaveBeenCalledTimes(1)
		expect(strict).not.toHaveBeenCalled()
	})

	it('uses the strict middleware for every other route', () => {
		const { docs, strict } = run('/api/v1/audit-logs')

		expect(strict).toHaveBeenCalledTimes(1)
		expect(docs).not.toHaveBeenCalled()
	})
})
