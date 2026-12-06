import type { Currency } from '../../generated/prisma/client.js'
import type { Money } from '../../types/money.js'

/**
 * The one way money leaves the app: a `bigint` in minor units becomes `{ amount, currency }` with a plain
 * integer amount (spec 0003, AC-7). It refuses an amount a JSON number cannot hold exactly, instead of
 * rounding it: money must never change in transit.
 */
export const toMoney = (amount: bigint, currency: Currency): Money => {
	const plain = Number(amount)

	if (!Number.isSafeInteger(plain))
		throw new RangeError(`Amount ${amount} is too large to send as a JSON number`)

	return { amount: plain, currency }
}

/** The smaller of two money amounts. `Math.min` does not take a `bigint`. */
export const minMinor = (a: bigint, b: bigint): bigint => {
	if (a < b) return a

	return b
}
