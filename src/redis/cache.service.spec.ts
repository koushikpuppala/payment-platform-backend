import type { LoggerService } from '../common/logger/logger.service.js'
import { CacheService } from './cache.service.js'
import type { RedisService } from './redis.service.js'

const build = (redis: Partial<RedisService>) =>
	new CacheService(redis as RedisService, { warn: vi.fn() } as unknown as LoggerService)

describe('CacheService', () => {
	it('returns the cached value without calling load', async () => {
		const load = vi.fn()
		const cache = build({ get: vi.fn().mockResolvedValue('{"a":1}') })

		expect(await cache.remember('k', 10, load)).toEqual({ a: 1 })
		expect(load).not.toHaveBeenCalled()
	})

	it('loads and stores on a miss', async () => {
		const set = vi.fn()
		const cache = build({ get: vi.fn().mockResolvedValue(null), set })

		expect(await cache.remember('k', 10, async () => ({ a: 2 }))).toEqual({ a: 2 })
		expect(set).toHaveBeenCalledWith('k', '{"a":2}', 10)
	})

	it('still works when Redis is down', async () => {
		const down = vi.fn().mockRejectedValue(new Error('down'))
		const cache = build({ get: down, set: down, incr: down })

		expect(await cache.remember('k', 10, async () => 'fresh')).toBe('fresh')
		expect(await cache.version('notes')).toBe(0)
		await expect(cache.invalidate('notes')).resolves.toBeUndefined()
	})
})
