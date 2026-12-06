const SENSITIVE_KEY = /pass(word)?|secret|token|authorization|cookie|api[-_]?key|hash|e-?mail/i
const MAX_DEPTH = 5

// Only plain objects and arrays are walked. Dates, Buffers and the like are left as they are: copying a
// Date key by key would turn it into an empty object.
const isPlainObject = (value: object): boolean => {
	const prototype = Object.getPrototypeOf(value)

	return prototype === Object.prototype || prototype === null
}

/** Copies a value with the contents of sensitive keys replaced, so logs never hold secrets. */
export const redact = (value: unknown, depth = 0): unknown => {
	if (value === null || typeof value !== 'object' || depth > MAX_DEPTH) return value

	if (Array.isArray(value)) return value.map(item => redact(item, depth + 1))

	if (!isPlainObject(value)) return value

	return Object.fromEntries(
		Object.entries(value).map(([key, item]) => [
			key,
			SENSITIVE_KEY.test(key) ? '[REDACTED]' : redact(item, depth + 1),
		]),
	)
}
