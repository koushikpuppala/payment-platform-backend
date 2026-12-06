import { Injectable } from '@nestjs/common'
import { Clock } from '../../common/clock/clock.js'
import { DatabaseService } from '../../database/database.service.js'
import { AttemptStatus, PaymentStatus } from '../../generated/prisma/client.js'
import { GatewayService } from '../gateways/gateway.service.js'
import type { AdminOverviewDto } from './dto/adminOverview.dto.js'

const DAY_MS = 86_400_000
const WINDOW_DAYS = 7
const RECENT = 10

/** The numbers behind the admin dashboard (spec 0008 G-AC-2). Read fresh every time: it is never cached. */
@Injectable()
export class AdminService {
	constructor(
		private readonly db: DatabaseService,
		private readonly clock: Clock,
		private readonly gateways: GatewayService,
	) {}

	async overview(): Promise<AdminOverviewDto> {
		const since = new Date(this.clock.now().getTime() - WINDOW_DAYS * DAY_MS)
		const [grouped, failures, deadJobs, gateways] = await Promise.all([
			this.db.payment.groupBy({
				by: ['status'],
				where: { createdAt: { gte: since } },
				_count: { _all: true },
			}),
			this.db.paymentAttempt.findMany({
				where: { status: AttemptStatus.FAILED },
				orderBy: [{ completedAt: 'desc' }, { id: 'desc' }],
				take: RECENT,
				include: { payment: { include: { invoice: { select: { number: true } } } } },
			}),
			this.db.outboxEvent.count({ where: { status: 'DEAD' } }),
			this.gateways.list({ page: 1, limit: 100 }),
		])
		const counts = new Map(grouped.map(row => [row.status, row._count._all]))

		return {
			windowDays: WINDOW_DAYS,
			payments: Object.values(PaymentStatus).map(status => ({
				status,
				count: counts.get(status) ?? 0,
			})),
			gateways: gateways.data,
			recentFailures: failures.map(row => ({
				paymentId: row.paymentId,
				invoiceNumber: row.payment.invoice.number,
				gateway: row.gateway,
				failureCode: row.failureCode,
				at: (row.completedAt ?? row.updatedAt).toISOString(),
			})),
			deadJobs,
		}
	}
}
