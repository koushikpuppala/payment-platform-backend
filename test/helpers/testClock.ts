import { Clock } from '../../src/common/clock/clock.js'

const SECOND = 1000
const DAY = 86_400 * SECOND

/**
 * A `Clock` a test can move. Hand it to `createApp({ clock })` and token expiry, session rotation, the grace window
 * and the 30 day cap all follow it, with no waiting.
 */
export class TestClock extends Clock {
	private current = Date.now()

	override now(): Date {
		return new Date(this.current)
	}

	advanceSeconds(seconds: number): void {
		this.current += seconds * SECOND
	}

	advanceDays(days: number): void {
		this.current += days * DAY
	}
}
