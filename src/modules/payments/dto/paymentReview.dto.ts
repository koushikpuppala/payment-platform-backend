import { ApiProperty, ApiSchema } from '@nestjs/swagger'
import {
	ApiDateTime,
	ApiMoney,
	ApiUuid,
} from '../../../common/openapi/decorators/apiProperties.decorator.js'
import {
	AttemptStatus,
	Gateway,
	InvoiceStatus,
	PaymentStatus,
} from '../../../generated/prisma/client.js'
import type { Money } from '../../../types/money.js'

/** One payment in the staff list (the `PaymentRow` schema). */
@ApiSchema({ name: 'PaymentRow' })
export class PaymentRowDto {
	@ApiUuid()
	id!: string

	@ApiProperty({ enum: PaymentStatus, enumName: 'PaymentStatus' })
	status!: PaymentStatus

	@ApiMoney()
	amount!: Money

	@ApiMoney({
		description:
			'Money collected beyond what the invoice could take, for example a second payment. Refund or review it.',
	})
	excess!: Money

	@ApiDateTime()
	createdAt!: string

	@ApiUuid()
	invoiceId!: string

	@ApiProperty({ example: 'INV-2026-0001' })
	invoiceNumber!: string

	@ApiProperty({ example: 'Asha Rao' })
	customerName!: string

	@ApiProperty({ example: 'MAIN' })
	branchCode!: string

	@ApiProperty({ type: 'integer' })
	attemptCount!: number

	@ApiProperty({ enum: AttemptStatus, enumName: 'AttemptStatus', nullable: true })
	latestAttemptStatus!: AttemptStatus | null

	@ApiProperty({ enum: Gateway, enumName: 'Gateway', nullable: true })
	latestGateway!: Gateway | null

	@ApiProperty({ type: 'string', nullable: true })
	latestFailureCode!: string | null
}

/** One attempt in a review (the `ReviewAttempt` schema). */
@ApiSchema({ name: 'ReviewAttempt' })
export class ReviewAttemptDto {
	@ApiUuid()
	id!: string

	@ApiProperty({ type: 'integer' })
	attemptNumber!: number

	@ApiProperty({ enum: Gateway, enumName: 'Gateway' })
	gateway!: Gateway

	@ApiProperty({ enum: AttemptStatus, enumName: 'AttemptStatus' })
	status!: AttemptStatus

	@ApiProperty({ type: 'string', nullable: true })
	providerReference!: string | null

	@ApiProperty({ type: 'string', nullable: true })
	failureCode!: string | null

	@ApiProperty({ type: 'string', nullable: true })
	failureMessage!: string | null

	@ApiDateTime({ nullable: true })
	startedAt!: string | null

	@ApiDateTime({ nullable: true })
	completedAt!: string | null
}

/** One provider event in a review (the `ReviewEvent` schema). Never the raw payload. */
@ApiSchema({ name: 'ReviewEvent' })
export class ReviewEventDto {
	@ApiProperty({ example: 'checkout.session.completed' })
	eventType!: string

	@ApiProperty({ type: 'string', nullable: true, example: 'applied' })
	outcome!: string | null

	@ApiProperty({ type: 'string', nullable: true, example: 'amount_mismatch' })
	processingError!: string | null

	@ApiProperty({
		description: 'True when the event was recorded as failed, so staff look at it first.',
	})
	flagged!: boolean

	@ApiDateTime()
	receivedAt!: string

	@ApiDateTime({ nullable: true })
	processedAt!: string | null
}

/** The invoice of a reviewed payment (the `ReviewInvoice` schema). */
@ApiSchema({ name: 'ReviewInvoice' })
export class ReviewInvoiceDto {
	@ApiUuid()
	id!: string

	@ApiProperty()
	number!: string

	@ApiProperty({ enum: InvoiceStatus, enumName: 'InvoiceStatus' })
	status!: InvoiceStatus

	@ApiMoney()
	outstanding!: Money
}

/** One payment with everything staff need to review a failure (the `PaymentReview` schema). */
@ApiSchema({ name: 'PaymentReview' })
export class PaymentReviewDto {
	@ApiUuid()
	id!: string

	@ApiProperty({ enum: PaymentStatus, enumName: 'PaymentStatus' })
	status!: PaymentStatus

	@ApiMoney()
	amount!: Money

	@ApiMoney()
	collected!: Money

	@ApiMoney()
	excess!: Money

	@ApiMoney({ description: 'The sum of succeeded refunds only.' })
	refunded!: Money

	@ApiDateTime()
	createdAt!: string

	@ApiProperty({ type: ReviewInvoiceDto })
	invoice!: ReviewInvoiceDto

	@ApiProperty()
	customerName!: string

	@ApiProperty()
	branchCode!: string

	@ApiProperty({ type: [ReviewAttemptDto] })
	attempts!: ReviewAttemptDto[]

	@ApiProperty({ type: [ReviewEventDto] })
	events!: ReviewEventDto[]
}
