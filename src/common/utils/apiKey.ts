import { timingSafeEqual } from 'node:crypto'

/** Compares the sent service key with the expected one in constant time, so timing reveals nothing about a guess. */
export const matchesApiKey = (sent: string, expected: string): boolean => {
	const a = Buffer.from(sent)
	const b = Buffer.from(expected)

	return a.length === b.length && timingSafeEqual(a, b)
}
