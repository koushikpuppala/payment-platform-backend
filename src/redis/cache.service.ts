import { Injectable } from '@nestjs/common'
import { LoggerService } from '../common/logger/logger.service.js'
import { RedisService } from './redis.service.js'

/**
 * A cache that never breaks a request: if Redis is down it logs a warning and runs the real query instead.
 *
 * Invalidation uses a version number per namespace. Every key includes the current version, so bumping it
 * makes all old keys unreachable at once (they expire on their own). No key scanning needed.
 */
@Injectable()
export class CacheService {
	constructor(
		private readonly redis: RedisService,
		private readonly logger: LoggerService,
	) {}

	/** Returns the cached value for `key`, or runs `load`, caches the result for `ttlSeconds` and returns it. */
	async remember<T>(key: string, ttlSeconds: number, load: () => Promise<T>): Promise<T> {
		try {
			const hit = await this.redis.get(key)

			if (hit) return JSON.parse(hit) as T
		} catch (error) {
			this.logger.warn('Cache read failed, using the database', error as Error, 'CacheService')
		}

		const value = await load()

		try {
			await this.redis.set(key, JSON.stringify(value), ttlSeconds)
		} catch (error) {
			this.logger.warn('Cache write failed', error as Error, 'CacheService')
		}

		return value
	}

	/** The current version of a namespace such as `notes`. Put it in your cache keys. */
	async version(namespace: string): Promise<number> {
		try {
			return Number((await this.redis.get(`${namespace}:version`)) ?? 0)
		} catch {
			return 0
		}
	}

	/** Call after a write: moves the namespace to a new version so old cached lists are never served. */
	async invalidate(namespace: string): Promise<void> {
		try {
			await this.redis.incr(`${namespace}:version`)
		} catch (error) {
			this.logger.warn('Cache invalidation failed', error as Error, 'CacheService')
		}
	}
}
