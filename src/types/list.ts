/** `asc` or `desc`, the two directions a list can be sorted in. */
export type SortDirection = 'asc' | 'desc'

/** A Prisma `orderBy` list built from a `sort` value: the sort field first, then `id` as tie breaker. */
export type OrderBy = Record<string, SortDirection>[]

/** The fields a list may be sorted by, plus each one with a leading `-` for descending. */
export type SortValues<T extends string> = T | `-${T}`
