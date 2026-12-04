import { Injectable, NotFoundException } from '@nestjs/common'
import { AuditLogService } from '../../src/modules/auditLog/auditLog.service.js'

type Probe = { id: string; title: string }

/**
 * Test only. An in memory record that is changed through `AuditLogService.recordChange`, the way real
 * services change their tables. It lets the audit, API key and rate limit tests run without a real feature.
 */
@Injectable()
export class ProbeService {
	private readonly items = new Map<string, Probe>()

	constructor(private readonly auditLog: AuditLogService) {}

	count = () => this.items.size

	reset = () => this.items.clear()

	create = (title: string) =>
		this.auditLog.recordChange(
			async () => {
				const item = { id: crypto.randomUUID(), title }

				this.items.set(item.id, item)

				return item
			},
			item => ({ action: 'CREATE', entity: 'probe', entityId: item.id, newData: item }),
		)

	update = (id: string, title: string) =>
		this.auditLog
			.recordChange(
				async () => {
					const before = this.items.get(id)

					if (!before) throw new NotFoundException('Probe not found.')

					const after = { id, title }

					this.items.set(id, after)

					return { before, after }
				},
				({ before, after }) => ({
					action: 'UPDATE',
					entity: 'probe',
					entityId: id,
					oldData: before,
					newData: after,
				}),
			)
			.then(({ after }) => after)

	remove = (id: string) =>
		this.auditLog.recordChange(
			async () => {
				const before = this.items.get(id)

				if (!before) throw new NotFoundException('Probe not found.')

				this.items.delete(id)

				return before
			},
			before => ({ action: 'DELETE', entity: 'probe', entityId: id, oldData: before }),
		)
}
