// Shapes shared by controllers, interceptors and filters. Declare shared types here, not inline.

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
	result?: T
	count?: number
	pagination?: PaginationMeta
}

/** A known error with the status and message to answer it with. */
export type HttpErrorInfo = {
	status: number
	message: string
}
