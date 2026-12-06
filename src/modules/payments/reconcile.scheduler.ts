import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common'
import { Clock } from '../../common/clock/clock.js'
import { LoggerService } from '../../common/logger/logger.service.js'
import { Configuration } from '../../config/configuration.js'
import { DatabaseService } from '../../database/database.service.js'
import { OutboxService } from '../outbox/outbox.service.js'
import { ReconcileService } from './reconcile.service.js'

export const RECONCILE_JOB = 'payment.reconcile'
const MINUTE_MS = 60_000

/**
 * Looks for attempts stuck pending and queues one reconcile job for each (spec 0008 E-AC-3), and registers the
 * handler that runs a job. At most one queued job exists per attempt, so a slow provider is not asked twice at once.
 */
@Injectable()
export class ReconcileScheduler implements OnModuleInit, OnModuleDestroy {
	private timer: NodeJS.Timeout | undefined

	constructor(
		private readonly db: DatabaseService,
		private readonly clock: Clock,
		private readonly config: Configuration,
		private readonly outbox: OutboxService,
		private readonly reconcile: ReconcileService,
		private readonly logger: LoggerService,
	) {}

	onModuleInit() {
		// The handler is always registered, so a job queued by hand or by another instance still runs here.
		this.outbox.register(RECONCILE_JOB, async event => {
			await this.reconcile.reconcileAttempt(event.aggregateId, 'reconcile')
		})

		if (!this.config.outboxWorkerEnabled) return

		this.timer = setInterval(
			() =>
				void this.enqueueStale().catch(() =>
					this.logger.warn('Reconcile scan failed', 'ReconcileScheduler'),
				),
			this.config.reconcileIntervalMinutes * MINUTE_MS,
		)
		this.timer.unref()
	}

	onModuleDestroy() {
		clearInterval(this.timer)
	}

	/** Queues a job for every pending attempt older than the stale cutoff that has none queued. Returns how many. */
	async enqueueStale(): Promise<number> {
		const cutoff = new Date(
			this.clock.now().getTime() - this.config.reconcileStaleMinutes * MINUTE_MS,
		)

		return this.db.$transaction(async tx => {
			const stale = await tx.paymentAttempt.findMany({
				where: { status: 'PENDING', providerReference: { not: null }, createdAt: { lte: cutoff } },
				select: { id: true },
				take: 100,
			})
			const queued = await tx.outboxEvent.findMany({
				where: {
					type: RECONCILE_JOB,
					status: 'PENDING',
					aggregateId: { in: stale.map(row => row.id) },
				},
				select: { aggregateId: true },
			})
			const already = new Set(queued.map(row => row.aggregateId))
			const fresh = stale.filter(row => !already.has(row.id))

			for (const row of fresh)
				await this.outbox.enqueue(tx, {
					type: RECONCILE_JOB,
					aggregateType: 'payment_attempt',
					aggregateId: row.id,
					payload: {},
				})

			return fresh.length
		})
	}
}
