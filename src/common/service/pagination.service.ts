import { Injectable } from '@nestjs/common'
import type { PageQuery, PageWindow, Paginated } from '../../types/api.js'

const DEFAULT_LIMIT = 20
const MAX_LIMIT = 100

/** Shared paging maths, so every list endpoint pages the same way. */
@Injectable()
export class PaginationService {
	/** Turns `?page=2&limit=10` into the `skip` and `take` Prisma needs, with safe bounds. */
	resolve(query: PageQuery): PageWindow {
		const page = Math.max(1, Math.trunc(query.page ?? 1))
		const limit = Math.min(MAX_LIMIT, Math.max(1, Math.trunc(query.limit ?? DEFAULT_LIMIT)))

		return { page, limit, skip: (page - 1) * limit, take: limit }
	}

	/** Packs one page of rows with the numbers a client needs to draw page links. */
	build<T>(data: T[], total: number, window: Pick<PageWindow, 'page' | 'limit'>): Paginated<T> {
		return {
			data,
			pagination: {
				page: window.page,
				limit: window.limit,
				total,
				totalPages: Math.max(1, Math.ceil(total / window.limit)),
			},
		}
	}
}
