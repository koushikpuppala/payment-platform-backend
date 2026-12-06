import { Injectable } from '@nestjs/common'

/**
 * The one source of "now" for anything that decides whether time has passed: token expiry, session rotation,
 * idle and 30 day caps (spec 0001 rule 13, spec 0005). Never call `Date.now()` or SQL `now()` for those.
 * Tests replace it with a clock they can move.
 */
@Injectable()
export class Clock {
	now(): Date {
		return new Date()
	}
}
