import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common'
import { Clock } from '../../common/clock/clock.js'
import { LoggerService } from '../../common/logger/logger.service.js'
import { Configuration } from '../../config/configuration.js'
import { DatabaseService } from '../../database/database.service.js'
import type { OutboxEvent } from '../../generated/prisma/client.js'
import type { OutboxRun } from '../../types/outbox.js'
import { OutboxService } from './outbox.service.js'

const CONTEXT = 'OutboxWorker'
const BASE_DELAY_MS = 30_000
const MAX_DELAY_MS = 15 * 60_000
// The least a claimed row is leased for. The real lease is longer when the settings allow a slower batch.
const MIN_LEASE_MS = 5 * 60_000

/**
 * Runs the rows of the outbox (spec 0008 C-AC-2). A pass claims due rows with `FOR UPDATE SKIP LOCKED` and pushes their
 * `available_at` forward as a lease, in one statement, so two workers never take the same row and a crashed one loses
 * nothing. The handler then runs outside any transaction. Success marks the row sent. Failure keeps a short error code
 * (never a payload or a secret), delays the next try (30 seconds, doubling, at most 15 minutes), and after the
 * configured number of attempts the row is dead and an admin can requeue it.
 */
@Injectable()
export class OutboxWorker implements OnModuleInit, OnModuleDestroy {
	private timer: NodeJS.Timeout | undefined
	private running = false

	constructor(
		private readonly db: DatabaseService,
		private readonly outbox: OutboxService,
		private readonly clock: Clock,
		private readonly config: Configuration,
		private readonly logger: LoggerService,
	) {}

	onModuleInit() {
		if (!this.config.outboxWorkerEnabled) return

		this.timer = setInterval(() => void this.runOnce(), this.config.outboxPollSeconds * 1000)
		this.timer.unref()
	}

	onModuleDestroy() {
		clearInterval(this.timer)
	}

	/** One pass. Never throws and never overlaps itself. */
	async runOnce(): Promise<OutboxRun> {
		const result: OutboxRun = { claimed: 0, sent: 0, retried: 0, dead: 0 }

		if (this.running) return result

		this.running = true

		try {
			const rows = await this.claim()

			result.claimed = rows.length

			for (const row of rows) {
				const outcome = await this.runOne(row)

				result[outcome] += 1
			}
		} catch {
			this.logger.warn('Outbox pass failed', CONTEXT)
		} finally {
			this.running = false
		}

		return result
	}

	private async claim(): Promise<OutboxEvent[]> {
		const now = this.clock.now()
		// One whole batch of calls that all run to the provider timeout, doubled, and never under the floor.
		const leaseMs = Math.max(
			MIN_LEASE_MS,
			this.config.outboxBatch * this.config.gatewayTimeoutMs * 2,
		)
		const lease = new Date(now.getTime() + leaseMs)

		return this.db.$queryRaw<OutboxEvent[]>`
			UPDATE outbox_events SET available_at = ${lease}::timestamptz
			WHERE id IN (
				SELECT id FROM outbox_events
				WHERE status = 'pending' AND available_at <= ${now}::timestamptz
				ORDER BY available_at, id LIMIT ${this.config.outboxBatch}
				FOR UPDATE SKIP LOCKED)
			RETURNING id, type, aggregate_type AS "aggregateType", aggregate_id AS "aggregateId", payload, status,
				attempts, available_at AS "availableAt", sent_at AS "sentAt", last_error AS "lastError",
				request_id AS "requestId", created_at AS "createdAt", updated_at AS "updatedAt"`
	}

	private async runOne(row: OutboxEvent): Promise<'sent' | 'retried' | 'dead'> {
		const handler = this.outbox.handlerFor(row.type)

		try {
			if (!handler) throw new Error('no_handler')

			await handler(row)
			await this.db.outboxEvent.update({
				where: { id: row.id },
				data: { status: 'SENT', sentAt: this.clock.now(), lastError: null },
			})

			return 'sent'
		} catch (error) {
			const attempts = row.attempts + 1
			const dead = attempts >= this.config.outboxMaxAttempts
			const delay = Math.min(BASE_DELAY_MS * 2 ** (attempts - 1), MAX_DELAY_MS)
			const code =
				error instanceof Error && /^[a-z_]{3,40}$/.test(error.message)
					? error.message
					: 'handler_failed'

			await this.db.outboxEvent.update({
				where: { id: row.id },
				data: {
					attempts,
					lastError: code,
					status: dead ? 'DEAD' : 'PENDING',
					availableAt: new Date(this.clock.now().getTime() + delay),
				},
			})

			if (dead) this.logger.warn('Outbox job is dead', CONTEXT, { id: row.id, type: row.type })

			return dead ? 'dead' : 'retried'
		}
	}
}
