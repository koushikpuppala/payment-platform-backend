import { Injectable } from '@nestjs/common'
import { requestContextStorage } from '../../common/context/requestContext.js'
import { redact } from '../../common/utils/redact.js'
import { LoggerService } from '../../common/logger/logger.service.js'
import { PaginationService } from '../../common/service/pagination.service.js'
import { toOrderBy } from '../../common/utils/sort.js'
import { Configuration } from '../../config/configuration.js'
import { DatabaseService } from '../../database/database.service.js'
import type { Prisma } from '../../generated/prisma/client.js'
import type { Paginated } from '../../types/api.js'
import type { AuditEntry } from '../../types/audit.js'
import type { AuditLogLine } from '../../types/logger.js'
import { toAuditLogDto } from './auditLog.mapper.js'
import type { AuditLogDto } from './dto/auditLog.dto.js'
import type { QueryAuditLogDto } from './dto/queryAuditLog.dto.js'

// Dates and the like become plain JSON, which is what the Json columns hold.
const toJson = (value: unknown): Prisma.InputJsonValue | undefined =>
	value === undefined ? undefined : (JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue)

// A secret that reaches an audit entry by mistake is masked before it is stored or logged (spec 0007 child 0001 AC-3).
const masked = (value: unknown): unknown => (value === undefined ? undefined : redact(value))

/**
 * The audit log: who changed what, and from where. Turned on and off with AUDIT_LOG_ENABLED.
 * When it is on, each change is saved to the `audit_logs` table in the same transaction as the change, and
 * a line is written to the audit file after the commit. When it is off, changes run without either.
 */
@Injectable()
export class AuditLogService {
	constructor(
		private readonly db: DatabaseService,
		private readonly logger: LoggerService,
		private readonly config: Configuration,
		private readonly pagination: PaginationService,
	) {}

	/**
	 * Runs `change` and records it. `change` must do all its reads and writes with the client it is given
	 * (`tx`), so that the change and its audit row are saved together or not at all. `describe` turns the
	 * result into the audit entry, so it can use ids and values the change produced.
	 */
	async recordChange<T>(
		change: (tx: Prisma.TransactionClient) => Promise<T>,
		describe: (result: T) => AuditEntry,
	): Promise<T> {
		if (!this.config.auditLogEnabled) return change(this.db)

		const { result, entry } = await this.db.$transaction(async tx => {
			const result = await change(tx)
			const entry = describe(result)

			await tx.auditLog.create({ data: this.rowFor(entry) })

			return { result, entry }
		})

		// Written after the commit, so a change that was rolled back never shows up in the file.
		this.logger.audit(this.lineFor(entry))

		return result
	}

	/**
	 * Writes audit rows with a transaction the caller already owns, so a money or access change and its audit
	 * rows commit together (spec 0006, cross child AC-3). Money services always open their own `$transaction`,
	 * whatever the audit setting, then call this inside it. With AUDIT_LOG_ENABLED=false it writes nothing.
	 * Call `announce` with the same entries after the commit, so the audit file never shows a rolled back change.
	 */
	async recordInTransaction(tx: Prisma.TransactionClient, entries: AuditEntry[]): Promise<void> {
		if (!this.config.auditLogEnabled || entries.length === 0) return

		await tx.auditLog.createMany({ data: entries.map(entry => this.rowFor(entry)) })
	}

	/** Writes the audit file lines for entries saved by `recordInTransaction`, after their transaction committed. */
	announce(entries: AuditEntry[]): void {
		if (!this.config.auditLogEnabled) return

		for (const entry of entries) this.logger.audit(this.lineFor(entry))
	}

	/** One page of audit entries, newest first unless `sort` says otherwise, optionally filtered. */
	async list(query: QueryAuditLogDto): Promise<Paginated<AuditLogDto>> {
		const window = this.pagination.resolve(query)
		const where: Prisma.AuditLogWhereInput = {
			entity: query.entity,
			entityId: query.entityId,
			actor: query.actor,
			action: query.action,
			requestId: query.requestId,
			// `from` is inclusive and `to` is exclusive.
			createdAt:
				query.from || query.to
					? {
							gte: query.from ? new Date(query.from) : undefined,
							lt: query.to ? new Date(query.to) : undefined,
						}
					: undefined,
		}

		const [rows, total] = await this.db.$transaction([
			this.db.auditLog.findMany({
				where,
				orderBy: toOrderBy(query.sort, '-createdAt'),
				skip: window.skip,
				take: window.take,
			}),
			this.db.auditLog.count({ where }),
		])

		return this.pagination.build(rows.map(toAuditLogDto), total, window)
	}

	private rowFor(entry: AuditEntry): Prisma.AuditLogUncheckedCreateInput {
		const context = requestContextStorage.getStore()

		return {
			action: entry.action,
			entity: entry.entity,
			entityId: entry.entityId,
			oldData: toJson(masked(entry.oldData)),
			newData: toJson(masked(entry.newData)),
			actor: entry.actor ?? context?.actor,
			ipAddress: context?.ip,
			userAgent: context?.userAgent,
			requestId: context?.requestId,
		}
	}

	private lineFor(entry: AuditEntry): AuditLogLine {
		const context = requestContextStorage.getStore()

		return {
			action: entry.action,
			entity: entry.entity,
			entityId: entry.entityId,
			actor: entry.actor ?? context?.actor,
			ip: context?.ip,
			userAgent: context?.userAgent,
			oldData: masked(entry.oldData),
			newData: masked(entry.newData),
		}
	}
}
