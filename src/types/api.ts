// Shapes shared by controllers, interceptors and filters. Declare shared types here, not inline.
import type { ErrorCode, FieldError } from './errors.js'

export type PaginationMeta = {
	page: number
	limit: number
	total: number
	totalPages: number
}

/** What a list method returns. The response interceptor turns it into `result` plus `pagination`. */
export type Paginated<T> = {
	data: T[]
	pagination: PaginationMeta
}

/** The `page` and `limit` a client may send. */
export type PageQuery = {
	page?: number
	limit?: number
}

/** The resolved page, ready to hand to Prisma as `skip` and `take`. */
export type PageWindow = {
	page: number
	limit: number
	skip: number
	take: number
}

/** The body of every response, success or error. */
export type ApiResponse<T = unknown> = {
	message: string
	statusCode: number
	timestamp: string
	endpoint: string
	requestId?: string
	error?: boolean
	/** On an error: the code from the registry (spec 0003), stable enough for a client to switch on. */
	code?: ErrorCode
	/** On a `VALIDATION_FAILED` error: one entry per failed field. */
	errors?: FieldError[]
	result?: T
	count?: number
	pagination?: PaginationMeta
}
