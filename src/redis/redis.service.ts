import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common'
import { Redis } from 'ioredis'
import { LoggerService } from '../common/logger/logger.service.js'
import { Configuration } from '../config/configuration.js'

/** A thin wrapper over ioredis. Add a method here when you need another Redis command. */
@Injectable()
export class RedisService implements OnModuleInit, OnModuleDestroy {
	private readonly client: Redis

	constructor(
		config: Configuration,
		private readonly logger: LoggerService,
	) {
		// lazyConnect + a small retry limit: a slow or missing Redis fails fast instead of hanging requests.
		this.client = new Redis(config.redisUrl, { lazyConnect: true, maxRetriesPerRequest: 1 })

		this.client.on('error', error => this.logger.error('Redis error', error, 'RedisService'))
	}

	onModuleInit() {
		// Connect in the background. The app still starts when Redis is down; /api/health/ready reports it.
		this.client.connect().catch(() => undefined)
	}

	async onModuleDestroy() {
		await this.client.quit().catch(() => this.client.disconnect())
	}

	get(key: string) {
		return this.client.get(key)
	}

	async set(key: string, value: string, ttlSeconds?: number) {
		if (ttlSeconds) await this.client.set(key, value, 'EX', ttlSeconds)
		else await this.client.set(key, value)
	}

	del(key: string) {
		return this.client.del(key)
	}

	incr(key: string) {
		return this.client.incr(key)
	}

	ping() {
		return this.client.ping()
	}
}
