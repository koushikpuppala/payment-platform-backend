import { PaginationService } from '../../common/service/pagination.service.js'
import { requestContextStorage } from '../../common/context/requestContext.js'
import type { LoggerService } from '../../common/logger/logger.service.js'
import type { Configuration } from '../../config/configuration.js'
import type { DatabaseService } from '../../database/database.service.js'
import { AuditLogService } from './auditLog.service.js'

const build = (enabled: boolean) => {
	const create = vi.fn()
	const tx = { auditLog: { create } }
	const db = {
		...tx,
		$transaction: vi.fn(async (run: (client: unknown) => unknown) => run(tx)),
	}
	const logger = { audit: vi.fn() }
	const service = new AuditLogService(
		db as unknown as DatabaseService,
		logger as unknown as LoggerService,
		{ auditLogEnabled: enabled } as Configuration,
		new PaginationService(),
	)

	return { service, db, tx, create, logger }
}

const context = { requestId: 'req-1', ip: '10.0.0.1', userAgent: 'test-agent', actor: 'api-key' }

describe('AuditLogService, switched on', () => {
	it('saves the audit row in the same transaction as the change, then writes the audit line', async () => {
		const { service, db, tx, create, logger } = build(true)
		const when = new Date('2026-12-03T12:00:00.000Z')
		const change = vi.fn(async () => ({ id: 'n1', title: 'Hello', createdAt: when }))

		const result = await requestContextStorage.run(context, () =>
			service.recordChange(change, created => ({
				action: 'CREATE',
				entity: 'note',
				entityId: created.id,
				newData: created,
			})),
		)

		expect(result.id).toBe('n1')
		expect(db.$transaction).toHaveBeenCalledOnce()
		expect(change).toHaveBeenCalledWith(tx)
		expect(create).toHaveBeenCalledWith({
			data: {
				action: 'CREATE',
				entity: 'note',
				entityId: 'n1',
				oldData: undefined,
				newData: { id: 'n1', title: 'Hello', createdAt: '2026-12-03T12:00:00.000Z' },
				actor: 'api-key',
				ipAddress: '10.0.0.1',
				userAgent: 'test-agent',
				requestId: 'req-1',
			},
		})
		expect(logger.audit).toHaveBeenCalledWith(
			expect.objectContaining({
				action: 'CREATE',
				entity: 'note',
				entityId: 'n1',
				actor: 'api-key',
				ip: '10.0.0.1',
			}),
		)
	})

	it('saves nothing and writes no audit line when the change fails', async () => {
		const { service, create, logger } = build(true)

		await expect(
			service.recordChange(
				async () => {
					throw new Error('nope')
				},
				() => ({ action: 'DELETE', entity: 'note', entityId: 'n1' }),
			),
		).rejects.toThrow('nope')

		expect(create).not.toHaveBeenCalled()
		expect(logger.audit).not.toHaveBeenCalled()
	})

	it('does not write the audit line when saving the audit row fails', async () => {
		const { service, create, logger } = build(true)

		create.mockRejectedValue(new Error('audit table missing'))

		await expect(
			service.recordChange(
				async () => 'done',
				() => ({ action: 'CREATE', entity: 'note', entityId: 'n1' }),
			),
		).rejects.toThrow('audit table missing')

		expect(logger.audit).not.toHaveBeenCalled()
	})
})

describe('AuditLogService, switched off', () => {
	it('runs the change against the database directly: no transaction, no row, no line', async () => {
		const { service, db, create, logger } = build(false)
		const change = vi.fn(async () => 'result')
		const describe = vi.fn()

		expect(await service.recordChange(change, describe)).toBe('result')
		expect(change).toHaveBeenCalledWith(db)
		expect(db.$transaction).not.toHaveBeenCalled()
		expect(create).not.toHaveBeenCalled()
		expect(logger.audit).not.toHaveBeenCalled()
		expect(describe).not.toHaveBeenCalled()
	})
})

describe('AuditLogService.list', () => {
	it('filters, pages and returns newest first', async () => {
		const { service, db } = build(true)
		const findMany = vi.fn()
		const count = vi.fn()

		Object.assign(db, {
			auditLog: { findMany, count },
			$transaction: vi.fn().mockResolvedValue([[{ id: 'a' }], 1]),
		})

		const page = await service.list({ entity: 'note', action: 'UPDATE', page: 2, limit: 10 })

		expect(page).toEqual({
			data: [{ id: 'a' }],
			pagination: { page: 2, limit: 10, total: 1, totalPages: 1 },
		})
		expect(findMany).toHaveBeenCalledWith({
			where: { entity: 'note', entityId: undefined, action: 'UPDATE', requestId: undefined },
			orderBy: { createdAt: 'desc' },
			skip: 10,
			take: 10,
		})
	})
})
