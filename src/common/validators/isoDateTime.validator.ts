import { applyDecorators } from '@nestjs/common'
import { IsISO8601, Matches } from 'class-validator'

// A time of day, then `Z` or an offset: `2026-12-05T10:00:00Z`, `2026-12-05T15:30:00+05:30`.
const WITH_ZONE = /T[\d:.,]+(?:Z|[+-]\d{2}(?::?\d{2})?)$/i

/**
 * A date time in ISO 8601 that says which zone it is in (`Z` or an offset), so `from` and `to` filters mean
 * the same instant for every caller. A `+` in an offset must be sent as `%2B` in a query string.
 */
export const IsIsoDateTime = () =>
	applyDecorators(
		IsISO8601({ strict: true }),
		Matches(WITH_ZONE, {
			message: '$property must be an ISO 8601 date time that ends in Z or carries an offset',
		}),
	)
