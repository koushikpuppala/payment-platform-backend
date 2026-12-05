import { Injectable } from '@nestjs/common'
import type { PageQuery, PageWindow, Paginated } from '../../types/api.js'
import { AppException } from '../errors/appException.js'
import { DEFAULT_PAGE_LIMIT, MAX_PAGE_LIMIT } from './pagination.constants.js'

/** Shared paging maths, so every list endpoint pages the same way. */
@Injectable()
export class PaginationService {
	/**
	 * Turns `?page=2&limit=10` into the `skip` and `take` Prisma needs. The query DTO already refuses a `limit`
	 * above the maximum; this refuses it again for a caller that skipped the DTO, because quietly returning fewer
	 * rows than were asked for would hide a bug.
	 */
	resolve(query: PageQuery): PageWindow {
		const page = Math.max(1, Math.trunc(query.page ?? 1))
		const limit = Math.max(1, Math.trunc(query.limit ?? DEFAULT_PAGE_LIMIT))

		if (limit > MAX_PAGE_LIMIT)
			throw new AppException(
				'VALIDATION_FAILED',
				`limit must not be greater than ${MAX_PAGE_LIMIT}`,
				[{ field: 'limit', message: `limit must not be greater than ${MAX_PAGE_LIMIT}` }],
			)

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
