import { Injectable } from '@nestjs/common'
import { Clock } from '../../common/clock/clock.js'
import { AppException } from '../../common/errors/appException.js'
import { getRequestId } from '../../common/context/requestContext.js'
import { PaginationService } from '../../common/service/pagination.service.js'
import { toOrderBy } from '../../common/utils/sort.js'
import { DatabaseService } from '../../database/database.service.js'
import type { OutboxStatus, Prisma } from '../../generated/prisma/client.js'
import type { Paginated } from '../../types/api.js'
import type { AuthContext } from '../../types/auth.js'
import { AuditLogService } from '../auditLog/auditLog.service.js'
import type { OutboxEntry, OutboxHandler } from '../../types/outbox.js'
import type { OutboxEventDto } from './dto/outboxEvent.dto.js'
import type { QueryOutboxDto } from './dto/queryOutbox.dto.js'

/**
 * The outbox (spec 0008 part C): work that must happen after a commit is written as a row in the same transaction as
 * the change, so a crash between the commit and the job loses nothing. `OutboxWorker` runs the rows later.
 */
@Injectable()
export class OutboxService {
	private readonly handlers = new Map<string, OutboxHandler>()

	constructor(
		private readonly db: DatabaseService,
		private readonly clock: Clock,
		private readonly pagination: PaginationService,
		private readonly audit: AuditLogService,
	) {}

	/** Writes one row inside the caller's transaction. The request id is kept, so a log line can be traced to its job. */
	async enqueue(tx: Prisma.TransactionClient, entry: OutboxEntry): Promise<void> {
		await tx.outboxEvent.create({
			data: {
				type: entry.type,
				aggregateType: entry.aggregateType,
				aggregateId: entry.aggregateId,
				payload: entry.payload,
				availableAt: entry.availableAt ?? this.clock.now(),
				requestId: getRequestId() ?? null,
			},
		})
	}

	/** A module registers the handler for its job type when it starts. One handler per type. */
	register(type: string, handler: OutboxHandler): void {
		this.handlers.set(type, handler)
	}

	handlerFor(type: string): OutboxHandler | undefined {
		return this.handlers.get(type)
	}

	async list(query: QueryOutboxDto): Promise<Paginated<OutboxEventDto>> {
		const window = this.pagination.resolve(query)
		const where: Prisma.OutboxEventWhereInput = query.status ? { status: query.status } : {}
		const [rows, total] = await this.db.$transaction([
			this.db.outboxEvent.findMany({
				where,
				orderBy: toOrderBy(query.sort, '-createdAt'),
				skip: window.skip,
				take: window.take,
			}),
			this.db.outboxEvent.count({ where }),
		])

		return this.pagination.build(
			rows.map(row => ({
				id: row.id,
				type: row.type,
				aggregateType: row.aggregateType,
				aggregateId: row.aggregateId,
				status: row.status as OutboxStatus,
				attempts: row.attempts,
				lastError: row.lastError,
				createdAt: row.createdAt.toISOString(),
				availableAt: row.availableAt.toISOString(),
			})),
			total,
			window,
		)
	}

	/** Puts a dead row back in the queue with a clean count, and records who did it. Only a dead row can be requeued. */
	async requeue(id: string, auth: AuthContext): Promise<void> {
		await this.audit.recordChange(
			async tx => {
				const changed = await tx.outboxEvent.updateMany({
					where: { id, status: 'DEAD' },
					data: { status: 'PENDING', attempts: 0, lastError: null, availableAt: this.clock.now() },
				})

				if (changed.count === 0) throw new AppException('NOT_FOUND', 'No dead job with this id.')

				return null
			},
			() => ({
				action: 'UPDATE',
				entity: 'outbox_event',
				entityId: id,
				oldData: { status: 'DEAD' },
				newData: { status: 'PENDING', requeuedBy: auth.userId },
			}),
		)
	}
}
