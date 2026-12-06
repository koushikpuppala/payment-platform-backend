import type { OutboxEvent, Prisma } from '../generated/prisma/client.js'

/** What a caller enqueues, inside its own transaction. Money in a payload is a decimal string. */
export type OutboxEntry = {
	type: string
	aggregateType: string
	aggregateId: string
	payload: Prisma.InputJsonValue
	/** When the work may first run. Defaults to now. */
	availableAt?: Date
}

/** One kind of background work. It must be safe to run twice for the same row. */
export type OutboxHandler = (event: OutboxEvent) => Promise<void>

/** What one pass of the worker did. */
export type OutboxRun = { claimed: number; sent: number; retried: number; dead: number }
