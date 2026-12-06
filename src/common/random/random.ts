import { Injectable } from '@nestjs/common'
import { randomInt } from 'node:crypto'

/**
 * The one source of randomness for a business rule (weighted gateway routing). Tests replace it with a seeded one, so
 * a spread of 10,000 picks is exact and repeatable. Returns a number from 0 up to, but not including, 1.
 */
@Injectable()
export class Random {
	next(): number {
		return randomInt(0, 2 ** 31) / 2 ** 31
	}
}
