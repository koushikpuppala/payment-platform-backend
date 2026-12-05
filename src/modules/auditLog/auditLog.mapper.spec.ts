import type { AuditLog } from '../../generated/prisma/client.js'
import { toAuditLogDto } from './auditLog.mapper.js'

const row = (overrides: Partial<AuditLog> = {}): AuditLog => ({
	id: '0192f4b8-2a31-7c4e-8d55-6f1f1b0a7c10',
	action: 'UPDATE',
	entity: 'invoice',
	entityId: 'inv_1',
	oldData: { status: 'DRAFT' },
	newData: { status: 'OPEN' },
	actor: 'user_1',
	ipAddress: '203.0.113.9',
	userAgent: 'Mozilla/5.0',
	requestId: 'req_1',
	createdAt: new Date('2026-12-05T10:15:30.123Z'),
	...overrides,
})

// covers: spec 0003 AC-7 (timestamps are ISO 8601 UTC with milliseconds and a Z) and the AuditLog schema
describe('toAuditLogDto', () => {
	it('maps every field and writes the timestamp as ISO 8601 UTC with milliseconds', () => {
		expect(toAuditLogDto(row())).toEqual({
			id: '0192f4b8-2a31-7c4e-8d55-6f1f1b0a7c10',
			action: 'UPDATE',
			entity: 'invoice',
			entityId: 'inv_1',
			oldData: { status: 'DRAFT' },
			newData: { status: 'OPEN' },
			actor: 'user_1',
			ipAddress: '203.0.113.9',
			requestId: 'req_1',
			createdAt: '2026-12-05T10:15:30.123Z',
		})
	})

	it('never lets the user agent reach the client', () => {
		expect(toAuditLogDto(row())).not.toHaveProperty('userAgent')
	})

	it('only passes the columns it names, so a new column cannot leak by accident', () => {
		const extra = { ...row(), secretColumn: 'hidden' } as AuditLog

		expect(toAuditLogDto(extra)).not.toHaveProperty('secretColumn')
	})

	it('keeps the milliseconds of a timestamp that has none as .000', () => {
		expect(toAuditLogDto(row({ createdAt: new Date('2026-12-05T00:00:00Z') })).createdAt).toBe(
			'2026-12-05T00:00:00.000Z',
		)
	})

	it('answers null for a missing before value (a create) and keeps the after value', () => {
		const dto = toAuditLogDto(row({ action: 'CREATE', oldData: null }))

		expect(dto.oldData).toBeNull()
		expect(dto.newData).toEqual({ status: 'OPEN' })
	})

	it('answers null for a JSON column that holds an array, a string, a number or a boolean', () => {
		for (const value of [['a'], 'text', 5, true]) {
			const dto = toAuditLogDto(row({ oldData: value, newData: value }))

			expect(dto.oldData).toBeNull()
			expect(dto.newData).toBeNull()
		}
	})

	it('keeps nullable columns as null', () => {
		const dto = toAuditLogDto(row({ actor: null, ipAddress: null, requestId: null }))

		expect(dto).toMatchObject({ actor: null, ipAddress: null, requestId: null })
	})
})
