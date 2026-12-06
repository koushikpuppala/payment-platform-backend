import { Injectable } from '@nestjs/common'
import { AccessScopeService } from '../../common/auth/accessScope.service.js'
import { AppException } from '../../common/errors/appException.js'
import { PaginationService } from '../../common/service/pagination.service.js'
import { toMoney } from '../../common/utils/money.js'
import { toOrderBy } from '../../common/utils/sort.js'
import { DatabaseService } from '../../database/database.service.js'
import { AttemptStatus, type Prisma, RefundStatus } from '../../generated/prisma/client.js'
import type { Paginated } from '../../types/api.js'
import type { AuthContext } from '../../types/auth.js'
import { outstandingMinor } from '../invoices/invoice.mapper.js'
import type { PaymentReviewDto, PaymentRowDto } from './dto/paymentReview.dto.js'
import type { QueryPaymentDto } from './dto/queryPayment.dto.js'

/**
 * Staff payment search and failure review (spec 0007 child 0003). The caller's scope (`AccessScopeService`) is
 * applied first and the filters can only narrow it. A payment outside the scope answers like a missing one.
 * Nothing here returns a raw event payload, a key or a secret.
 */
@Injectable()
export class PaymentSearchService {
	constructor(
		private readonly db: DatabaseService,
		private readonly scope: AccessScopeService,
		private readonly pagination: PaginationService,
	) {}

	async list(auth: AuthContext, query: QueryPaymentDto): Promise<Paginated<PaymentRowDto>> {
		const window = this.pagination.resolve(query)
		const and: Prisma.PaymentWhereInput[] = [await this.scope.paymentWhere(auth)]

		if (query.status) and.push({ status: query.status })

		if (query.gateway) and.push({ attempts: { some: { gateway: query.gateway } } })

		if (query.branch) and.push({ branch: { code: query.branch } })

		if (query.invoiceNumber)
			and.push({ invoice: { number: { equals: query.invoiceNumber, mode: 'insensitive' } } })

		if (query.providerReference)
			and.push({ attempts: { some: { providerReference: query.providerReference } } })

		if (query.hasFailedAttempt) and.push({ attempts: { some: { status: AttemptStatus.FAILED } } })

		if (query.customer)
			and.push({
				customer: {
					OR: [
						{ name: { contains: query.customer, mode: 'insensitive' } },
						{ user: { email: { contains: query.customer, mode: 'insensitive' } } },
					],
				},
			})

		if (query.from || query.to)
			and.push({
				createdAt: {
					gte: query.from ? new Date(query.from) : undefined,
					lt: query.to ? new Date(query.to) : undefined,
				},
			})

		const where: Prisma.PaymentWhereInput = { AND: and }
		const [rows, total] = await this.db.$transaction([
			this.db.payment.findMany({
				where,
				orderBy: toOrderBy(query.sort, '-createdAt'),
				skip: window.skip,
				take: window.take,
				include: {
					invoice: { select: { number: true } },
					customer: { select: { name: true } },
					branch: { select: { code: true } },
					attempts: { orderBy: { attemptNumber: 'desc' } },
				},
			}),
			this.db.payment.count({ where }),
		])

		return this.pagination.build(
			rows.map(row => ({
				id: row.id,
				status: row.status,
				amount: toMoney(row.amountMinor, row.currency),
				excess: toMoney(row.excessMinor, row.currency),
				createdAt: row.createdAt.toISOString(),
				invoiceId: row.invoiceId,
				invoiceNumber: row.invoice.number,
				customerName: row.customer.name,
				branchCode: row.branch.code,
				attemptCount: row.attempts.length,
				latestAttemptStatus: row.attempts[0]?.status ?? null,
				latestGateway: row.attempts[0]?.gateway ?? null,
				latestFailureCode: row.attempts[0]?.failureCode ?? null,
			})),
			total,
			window,
		)
	}

	async review(auth: AuthContext, id: string): Promise<PaymentReviewDto> {
		const row = await this.db.payment.findFirst({
			where: { id, ...(await this.scope.paymentWhere(auth)) },
			include: {
				invoice: true,
				customer: { select: { name: true } },
				branch: { select: { code: true } },
				attempts: { orderBy: { attemptNumber: 'asc' } },
				events: { orderBy: { receivedAt: 'asc' } },
				refunds: { where: { status: RefundStatus.SUCCEEDED }, select: { amountMinor: true } },
			},
		})

		if (!row) throw new AppException('NOT_FOUND', 'Payment not found.')

		const refunded = row.refunds.reduce((sum, refund) => sum + refund.amountMinor, 0n)
		const events = row.events.map(event => ({
			eventType: event.eventType,
			outcome: event.outcome,
			processingError: event.processingError,
			flagged: event.outcome === 'FAILED',
			receivedAt: event.receivedAt.toISOString(),
			processedAt: event.processedAt?.toISOString() ?? null,
		}))

		return {
			id: row.id,
			status: row.status,
			amount: toMoney(row.amountMinor, row.currency),
			collected: toMoney(row.collectedMinor, row.currency),
			excess: toMoney(row.excessMinor, row.currency),
			refunded: toMoney(refunded, row.currency),
			createdAt: row.createdAt.toISOString(),
			invoice: {
				id: row.invoice.id,
				number: row.invoice.number,
				status: row.invoice.status,
				outstanding: toMoney(outstandingMinor(row.invoice), row.invoice.currency),
			},
			customerName: row.customer.name,
			branchCode: row.branch.code,
			attempts: row.attempts.map(attempt => ({
				id: attempt.id,
				attemptNumber: attempt.attemptNumber,
				gateway: attempt.gateway,
				status: attempt.status,
				providerReference: attempt.providerReference,
				failureCode: attempt.failureCode,
				failureMessage: attempt.failureMessage,
				startedAt: attempt.startedAt?.toISOString() ?? null,
				completedAt: attempt.completedAt?.toISOString() ?? null,
			})),
			// Events that failed come first, each group in the order received.
			events: [...events.filter(e => e.flagged), ...events.filter(e => !e.flagged)],
		}
	}
}
