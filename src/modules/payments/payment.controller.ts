import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common'
import { ApiOperation, ApiTags } from '@nestjs/swagger'
import { CurrentAuth } from '../../common/decorators/currentAuth.decorator.js'
import { IdempotencyKey } from '../../common/decorators/idempotencyKey.decorator.js'
import { IdempotentRoute } from '../../common/decorators/idempotentRoute.decorator.js'
import { Message } from '../../common/decorators/message.decorator.js'
import { RequirePermission } from '../../common/decorators/requirePermission.decorator.js'
import { ApiPaginatedEnvelope } from '../../common/openapi/decorators/apiEnvelope.decorator.js'
import { ApiEnvelope } from '../../common/openapi/decorators/apiEnvelope.decorator.js'
import { ApiStandardErrors } from '../../common/openapi/decorators/apiStandardErrors.decorator.js'
import type { AuthContext } from '../../types/auth.js'
import { CreatePaymentDto, PaymentDto, PaymentStatusDto } from './dto/createPayment.dto.js'
import { PaymentReviewDto, PaymentRowDto } from './dto/paymentReview.dto.js'
import { ReconcileResultDto } from './dto/reconcileResult.dto.js'
import { QueryPaymentDto } from './dto/queryPayment.dto.js'
import { ReconcileService } from './reconcile.service.js'
import { PaymentSearchService } from './paymentSearch.service.js'
import { PaymentService } from './payment.service.js'

/**
 * Starts a payment for one of the caller's own invoices (`payments.create`, customers only) and reads a payment
 * (`payments.read`, scoped by `AccessScopeService`).
 */
@Controller('payments')
@ApiTags('Payments')
export class PaymentController {
	constructor(
		private readonly payments: PaymentService,
		private readonly search: PaymentSearchService,
		private readonly reconcile: ReconcileService,
	) {}

	@Post()
	@RequirePermission('payments.create')
	@IdempotentRoute()
	@Message('Payment started successfully.')
	@ApiOperation({
		summary: 'Pay an invoice',
		description:
			'Starts a payment for the full outstanding balance of an invoice and opens the provider checkout page. ' +
			'The amount, currency and gateway are never taken from the request. Whether the payment succeeded is ' +
			'decided only by the verified webhook, never by this answer.',
	})
	@ApiEnvelope(PaymentDto, 201)
	@ApiStandardErrors()
	create(
		@CurrentAuth() auth: AuthContext,
		@IdempotencyKey() key: string,
		@Body() body: CreatePaymentDto,
	) {
		return this.payments.create(auth, key, body)
	}

	@Get()
	@RequirePermission('payments.read')
	@Message('Payments fetched successfully.')
	@ApiOperation({
		summary: 'Search payments',
		description:
			"Payments in the caller's scope (a customer's own, a staff user's branches, all for an admin). Filters narrow it and never widen it.",
	})
	@ApiPaginatedEnvelope(PaymentRowDto)
	@ApiStandardErrors()
	list(@CurrentAuth() auth: AuthContext, @Query() query: QueryPaymentDto) {
		return this.search.list(auth, query)
	}

	@Post(':id/reconcile')
	@HttpCode(200)
	@RequirePermission('payments.reconcile')
	@Message('Payment reconciled.')
	@ApiOperation({
		summary: 'Reconcile a payment with the provider',
		description:
			"Asks the provider what happened to the payment's newest open attempt and settles it. Safe to repeat. Staff and admin, within their branches. Out of scope answers 404. A provider that cannot answer is 503.",
	})
	@ApiEnvelope(ReconcileResultDto)
	@ApiStandardErrors()
	reconcilePayment(@CurrentAuth() auth: AuthContext, @Param('id', new ParseUUIDPipe()) id: string) {
		return this.reconcile.reconcilePayment(auth, id)
	}

	@Get(':id/review')
	@RequirePermission('payments.reconcile')
	@Message('Payment review fetched successfully.')
	@ApiOperation({
		summary: 'Review one payment',
		description:
			'The payment, its invoice, every attempt with its failure, and the provider events (outcome only, never the payload). Staff and admin only. Out of scope answers 404.',
	})
	@ApiEnvelope(PaymentReviewDto)
	@ApiStandardErrors()
	review(@CurrentAuth() auth: AuthContext, @Param('id', new ParseUUIDPipe()) id: string) {
		return this.search.review(auth, id)
	}

	@Get(':id')
	@RequirePermission('payments.read')
	@Message('Payment fetched successfully.')
	@ApiOperation({
		summary: 'Get one of my payments',
		description:
			"The payment status, its invoice and its newest attempt. Only the backend decides the status, from verified provider events. A payment outside the caller's scope answers 404, the same as a missing one.",
	})
	@ApiEnvelope(PaymentStatusDto)
	@ApiStandardErrors()
	get(@CurrentAuth() auth: AuthContext, @Param('id', new ParseUUIDPipe()) id: string) {
		return this.payments.get(auth, id)
	}
}
