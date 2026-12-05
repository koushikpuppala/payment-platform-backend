import type { INestApplication } from '@nestjs/common'
import { SwaggerModule } from '@nestjs/swagger'
import type { NextFunction, Request, Response } from 'express'
import { buildOpenApiDocument } from './buildOpenApiDocument.js'
import { DOCS_JSON_PATH, DOCS_PATH } from './openapi.constants.js'

/** True for `/api/docs` and everything under it. Only these routes get the relaxed Content Security Policy. */
export const isDocsRequest = (path: string): boolean =>
	path === `/${DOCS_PATH}` || path.startsWith(`/${DOCS_PATH}/`)

/**
 * Serves the Swagger page and the raw document. They are mounted as plain Express routes, so the API key
 * guard and the rate limit never touch them and no `@Public()` is needed. The document is built on the first
 * request, after every module is ready.
 */
export const mountApiDocs = (app: INestApplication) => {
	SwaggerModule.setup(DOCS_PATH, app, () => buildOpenApiDocument(app), {
		jsonDocumentUrl: DOCS_JSON_PATH,
		raw: ['json'],
		customSiteTitle: 'Payment Platform API',
	})
}

/** Picks a middleware per request: the relaxed one for the docs, the strict one for everything else. */
export const byPath =
	(docs: (req: Request, res: Response, next: NextFunction) => void, strict: typeof docs) =>
	(req: Request, res: Response, next: NextFunction) =>
		isDocsRequest(req.path) ? docs(req, res, next) : strict(req, res, next)
