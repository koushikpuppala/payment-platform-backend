import { Injectable } from '@nestjs/common'
import { Configuration } from '../../config/configuration.js'
import { DatabaseService } from '../../database/database.service.js'
import type { AuditEntry } from '../../types/audit.js'
import type { LockResult, LockRow } from '../../types/auth.js'
import { AuditLogService } from '../auditLog/auditLog.service.js'

const MINUTE_MS = 60_000

/**
 * The account lock (spec 0007 child 0002 AC-8): after `LOGIN_LOCK_THRESHOLD` wrong passwords in a row the account is
 * locked for `LOGIN_LOCK_MINUTES`. The count and the lock change in ONE conditional SQL statement, never read then
 * write, so two parallel wrong guesses cannot both pass the threshold. A guess while the account is locked changes
 * nothing. The time comes from the `Clock` the caller passes in, never from SQL `now()`.
 */
@Injectable()
export class LoginLockService {
	constructor(
		private readonly db: DatabaseService,
		private readonly config: Configuration,
		private readonly audit: AuditLogService,
	) {}

	/** True while the account is locked at `now`. */
	isLocked(lockedUntil: Date | null | undefined, now: Date): boolean {
		return (
			lockedUntil !== null && lockedUntil !== undefined && lockedUntil.getTime() > now.getTime()
		)
	}

	/** Counts one wrong password. Writes the `account_lock` audit row when this very statement set the lock. */
	async recordFailure(userId: string, now: Date): Promise<LockResult> {
		const threshold = this.config.loginLockThreshold
		const lockUntil = new Date(now.getTime() + this.config.loginLockMinutes * MINUTE_MS)
		const entries: AuditEntry[] = []

		const result = await this.db.$transaction(async tx => {
			entries.length = 0

			// A lock that has passed starts the count again at 1. The statement that returns the threshold set the lock.
			const rows = await tx.$queryRaw<LockRow[]>`
				UPDATE users SET
					failed_login_count = CASE WHEN locked_until IS NOT NULL AND locked_until <= ${now}::timestamptz
						THEN 1 ELSE failed_login_count + 1 END,
					locked_until = CASE WHEN (CASE WHEN locked_until IS NOT NULL AND locked_until <= ${now}::timestamptz
						THEN 1 ELSE failed_login_count + 1 END) >= ${threshold}
						THEN ${lockUntil}::timestamptz ELSE NULL END
				WHERE id = ${userId}::uuid AND (locked_until IS NULL OR locked_until <= ${now}::timestamptz)
				RETURNING failed_login_count AS attempts, locked_until`

			const row = rows[0]

			if (!row) return { counted: false, locked: false } satisfies LockResult

			const locked = row.locked_until !== null

			if (locked) {
				entries.push({
					action: 'ACCOUNT_LOCK',
					entity: 'user',
					entityId: userId,
					newData: { lockedUntil: lockUntil.toISOString(), attempts: row.attempts },
					// An attacker caused it, not the account owner: the IP and user agent columns carry the lead.
					actor: 'anonymous',
				})
				await this.audit.recordInTransaction(tx, entries)
			}

			return { counted: true, locked } satisfies LockResult
		})

		this.audit.announce(entries)

		return result
	}
}
