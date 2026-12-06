import { Injectable } from '@nestjs/common'
import { Prisma, type Gateway } from '../../generated/prisma/client.js'
import { DatabaseService } from '../../database/database.service.js'

const DEGRADED_AFTER = 3
const DOWN_AFTER = 5

/**
 * Records how each gateway is doing (spec 0008 B-AC-3). Each call is one conditional SQL statement, run after the
 * provider call and never inside a payment transaction, so a health write can neither hold a lock nor roll back
 * money. Times come from the `Clock` the caller passes in. Health never throws: a failed write is only logged by the caller.
 */
@Injectable()
export class GatewayHealthService {
	constructor(private readonly db: DatabaseService) {}

	async recordSuccess(gateway: Gateway, now: Date): Promise<void> {
		await this.db.$executeRaw`
			UPDATE gateway_health SET status = 'healthy', consecutive_failures = 0, last_success_at = ${now}::timestamptz
			WHERE gateway = ${Prisma.sql`${gateway.toLowerCase()}::"Gateway"`}`
	}

	/** A reconcile that got an answer lifts a `down` gateway only. It never clears the create failure count of one that is not down. */
	async recordRecovery(gateway: Gateway, now: Date): Promise<void> {
		await this.db.$executeRaw`
			UPDATE gateway_health SET status = 'healthy', consecutive_failures = 0, last_success_at = ${now}::timestamptz
			WHERE gateway = ${Prisma.sql`${gateway.toLowerCase()}::"Gateway"`} AND status = 'down'`
	}

	async recordFailure(gateway: Gateway, code: string, now: Date): Promise<void> {
		await this.db.$executeRaw`
			UPDATE gateway_health SET
				consecutive_failures = consecutive_failures + 1,
				last_failure_at = ${now}::timestamptz,
				last_error_code = ${code},
				status = CASE
					WHEN consecutive_failures + 1 >= ${DOWN_AFTER} THEN 'down'::"GatewayHealthStatus"
					WHEN consecutive_failures + 1 >= ${DEGRADED_AFTER} THEN 'degraded'::"GatewayHealthStatus"
					ELSE status END
			WHERE gateway = ${Prisma.sql`${gateway.toLowerCase()}::"Gateway"`}`
	}
}
