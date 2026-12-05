import type { Currency } from '../generated/prisma/client.js'

/**
 * How money travels in the API: an integer in minor units (paise, cents) and a currency.
 * Inside the app money is a `bigint`; `toMoney()` is the only way out (spec 0003, AC-7).
 */
export type Money = {
	amount: number
	currency: Currency
}
