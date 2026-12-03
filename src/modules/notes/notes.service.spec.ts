import { NotFoundException } from '@nestjs/common'
import { PaginationService } from '../../common/service/pagination.service.js'
import type { DatabaseService } from '../../database/database.service.js'
import type { CacheService } from '../../redis/cache.service.js'
import type { AuditEntry } from '../../types/audit.js'
import type { AuditLogService } from '../auditLog/auditLog.service.js'
import { NotesService } from './notes.service.js'

const note = {
	id: 'a',
	title: 'Hello',
	content: null,
	createdAt: new Date(),
	updatedAt: new Date(),
}

const build = (db: Record<string, unknown>) => {
	const cache = {
		version: vi.fn().mockResolvedValue(0),
		invalidate: vi.fn(),
		remember: vi.fn((_key: string, _ttl: number, load: () => Promise<unknown>) => load()),
	}
	// A stand in for the audit log: runs the change against the fake database and keeps the entry it describes.
	const entries: AuditEntry[] = []
	const auditLog = {
		recordChange: vi.fn(
			async (
				change: (tx: unknown) => Promise<unknown>,
				describe: (result: never) => AuditEntry,
			) => {
				const result = await change(db)

				entries.push(describe(result as never))

				return result
			},
		),
	}
	const service = new NotesService(
		db as unknown as DatabaseService,
		cache as unknown as CacheService,
		new PaginationService(),
		auditLog as unknown as AuditLogService,
	)

	return { service, cache, entries }
}

describe('NotesService', () => {
	it('lists a page with pagination numbers', async () => {
		const { service } = build({
			note: { findMany: vi.fn(), count: vi.fn() },
			$transaction: vi.fn().mockResolvedValue([[note], 1]),
		})

		expect(await service.list({ page: 1, limit: 10 })).toEqual({
			data: [note],
			pagination: { page: 1, limit: 10, total: 1, totalPages: 1 },
		})
	})

	it('answers 404 for an unknown id', async () => {
		const { service } = build({ note: { findUnique: vi.fn().mockResolvedValue(null) } })

		await expect(service.get('missing')).rejects.toBeInstanceOf(NotFoundException)
	})

	it('audits a create and clears the cache', async () => {
		const { service, cache, entries } = build({ note: { create: vi.fn().mockResolvedValue(note) } })

		await service.create({ title: 'Hello' })

		expect(entries).toEqual([{ action: 'CREATE', entity: 'note', entityId: 'a', newData: note }])
		expect(cache.invalidate).toHaveBeenCalledWith('notes')
	})

	it('audits an update with the note before and after', async () => {
		const renamed = { ...note, title: 'New' }
		const { service, entries } = build({
			note: {
				findUnique: vi.fn().mockResolvedValue(note),
				update: vi.fn().mockResolvedValue(renamed),
			},
		})

		expect(await service.update('a', { title: 'New' })).toEqual(renamed)
		expect(entries).toEqual([
			{ action: 'UPDATE', entity: 'note', entityId: 'a', oldData: note, newData: renamed },
		])
	})

	it('audits a delete with the note as it was', async () => {
		const { service, entries } = build({
			note: { findUnique: vi.fn().mockResolvedValue(note), delete: vi.fn() },
		})

		await service.remove('a')

		expect(entries).toEqual([{ action: 'DELETE', entity: 'note', entityId: 'a', oldData: note }])
	})

	it('answers 404 and audits nothing when the note does not exist', async () => {
		const { service, cache, entries } = build({
			note: { findUnique: vi.fn().mockResolvedValue(null) },
		})

		await expect(service.update('x', { title: 'New' })).rejects.toBeInstanceOf(NotFoundException)
		await expect(service.remove('x')).rejects.toBeInstanceOf(NotFoundException)

		expect(entries).toEqual([])
		expect(cache.invalidate).not.toHaveBeenCalled()
	})

	it('turns a row that vanished mid change (P2025) into a 404', async () => {
		const missing = { code: 'P2025' }
		const { service } = build({
			note: {
				findUnique: vi.fn().mockResolvedValue(note),
				update: vi.fn().mockRejectedValue(missing),
				delete: vi.fn().mockRejectedValue(missing),
			},
		})

		await expect(service.update('x', { title: 'New' })).rejects.toBeInstanceOf(NotFoundException)
		await expect(service.remove('x')).rejects.toBeInstanceOf(NotFoundException)
	})
})
