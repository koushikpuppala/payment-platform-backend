/**
 * Paise to the decimal rupee string Cashfree takes (`80000n` becomes `"800.00"`), with no floating point.
 */
export const toRupeeString = (minor: bigint): string => {
	const whole = minor / 100n
	const part = (minor % 100n).toString().padStart(2, '0')

	return `${whole}.${part}`
}

/**
 * A rupee amount from a provider (`800`, `800.5`, `"800.50"`) to paise, with no floating point. Returns null for
 * anything that is not a plain non negative amount with at most two decimals.
 */
export const fromRupees = (value: number | string | undefined): bigint | null => {
	if (value === undefined) return null

	const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(String(value))

	if (!match) return null

	return BigInt(match[1] as string) * 100n + BigInt((match[2] ?? '').padEnd(2, '0') || '0')
}
