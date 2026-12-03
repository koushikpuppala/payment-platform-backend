import { Injectable, ServiceUnavailableException } from '@nestjs/common'
import { DatabaseService } from '../../database/database.service.js'
import { RedisService } from '../../redis/redis.service.js'

@Injectable()
export class HealthService {
	constructor(
		private readonly db: DatabaseService,
		private readonly redis: RedisService,
	) {}

	/** Checks the things the app cannot work without. Throws 503 naming whichever is down. */
	async ready() {
		const checks = {
			database: await this.up(() => this.db.$queryRaw`SELECT 1`),
			redis: await this.up(() => this.redis.ping()),
		}

		const down = Object.entries(checks)
			.filter(([, isUp]) => !isUp)
			.map(([name]) => name)

		if (down.length)
			throw new ServiceUnavailableException(`Not ready: ${down.join(', ')} unavailable.`)

		return { status: 'ok' as const, checks }
	}

	private up(check: () => Promise<unknown>): Promise<boolean> {
		return check().then(
			() => true,
			() => false,
		)
	}
}
