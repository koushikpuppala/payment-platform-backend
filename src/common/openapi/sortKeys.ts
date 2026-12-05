/**
 * Returns a copy with every object's keys in code unit order, so the same document always serialises to the
 * same bytes. Arrays keep their order (parameters and tags are in declaration order on purpose).
 */
export const sortKeys = <T>(value: T): T => {
	if (Array.isArray(value)) return value.map(item => sortKeys(item)) as T

	if (typeof value === 'object' && value !== null)
		return Object.fromEntries(
			Object.keys(value)
				.sort()
				.map(key => [key, sortKeys((value as Record<string, unknown>)[key])]),
		) as T

	return value
}

/** The exact text of `openapi.json`: tab indent and a trailing newline. */
export const serializeOpenApiDocument = (document: unknown): string =>
	`${JSON.stringify(document, null, '\t')}\n`
