import { Body, Controller, Get, Param, ParseUUIDPipe, Post } from '@nestjs/common'
import { ApiOperation, ApiTags } from '@nestjs/swagger'
import { CurrentAuth } from '../../common/decorators/currentAuth.decorator.js'
import { IdempotencyKey } from '../../common/decorators/idempotencyKey.decorator.js'
import { IdempotentRoute } from '../../common/decorators/idempotentRoute.decorator.js'
import { Message } from '../../common/decorators/message.decorator.js'
import { RequirePermission } from '../../common/decorators/requirePermission.decorator.js'
import { ApiEnvelope } from '../../common/openapi/decorators/apiEnvelope.decorator.js'
import { ApiStandardErrors } from '../../common/openapi/decorators/apiStandardErrors.decorator.js'
import type { AuthContext } from '../../types/auth.js'
import { CreatePaymentDto, PaymentDto, PaymentStatusDto } from './dto/createPayment.dto.js'
import { PaymentService } from './payment.service.js'

/**
 * Starts a payment for one of the caller's own invoices (`payments.create`, customers only) and reads a payment
 * (`payments.read`, scoped by `AccessScopeService`).
 */
@Controller('payments')
@ApiTags('Payments')
export class PaymentController {
	constructor(private readonly payments: PaymentService) {}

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
