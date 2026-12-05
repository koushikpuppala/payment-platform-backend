import type { OrderBy, SortValues } from '../../types/list.js'

/**
 * The allowlist of a list's `sort` parameter: each field, and each field with a leading `-` for descending.
 *   export const NOTE_SORTS = withDescending(['createdAt', 'title'] as const)
 */
export const withDescending = <const T extends readonly string[]>(
	fields: T,
): SortValues<T[number]>[] => [...fields, ...fields.map(field => `-${field}` as const)]

/**
 * Turns a checked `sort` value into a Prisma `orderBy` list. `id` is always the last key, in the same
 * direction, so two rows with the same sort value never swap places between pages.
 */
export const toOrderBy = (sort: string | undefined, fallback: string): OrderBy => {
	const value = sort ?? fallback
	const direction = value.startsWith('-') ? 'desc' : 'asc'
	const field = value.replace(/^-/, '')

	return field === 'id' ? [{ id: direction }] : [{ [field]: direction }, { id: direction }]
}
