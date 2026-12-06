import { ApiProperty, ApiSchema } from '@nestjs/swagger'
import { IsUUID } from 'class-validator'
import { ApiMoney, ApiUuid } from '../../../common/openapi/decorators/apiProperties.decorator.js'
import { AttemptStatus, InvoiceStatus, PaymentStatus } from '../../../generated/prisma/client.js'
import type { Money } from '../../../types/money.js'

/** The body of `POST /payments`. Nothing but the invoice: amount, currency and gateway are never sent. */
@ApiSchema({ name: 'CreatePaymentRequest' })
export class CreatePaymentDto {
	@ApiUuid({ description: 'The invoice to pay in full.' })
	@IsUUID()
	invoiceId!: string
}

/** A payment started for an invoice (the `Payment` schema). */
@ApiSchema({ name: 'Payment' })
export class PaymentDto {
	@ApiUuid()
	paymentId!: string

	@ApiProperty({ enum: PaymentStatus, enumName: 'PaymentStatus' })
	status!: PaymentStatus

	@ApiMoney()
	amount!: Money

	@ApiProperty({
		type: 'string',
		nullable: true,
		description:
			"Stripe's hosted page. Null when there is no open page: the customer goes to the payment status page.",
		example: 'https://checkout.stripe.com/c/pay/cs_test_123',
	})
	checkoutUrl!: string | null
}

/** The invoice a payment is for, as the status page shows it (the `PaymentInvoice` schema). */
@ApiSchema({ name: 'PaymentInvoice' })
export class PaymentInvoiceDto {
	@ApiUuid()
	id!: string

	@ApiProperty({ example: 'INV-2026-0001' })
	number!: string

	@ApiProperty({ enum: InvoiceStatus, enumName: 'InvoiceStatus' })
	status!: InvoiceStatus

	@ApiMoney({ description: 'What is still owed on the invoice. 0 unless it is open.' })
	outstanding!: Money
}

/** The newest attempt of a payment (the `PaymentAttemptSummary` schema). */
@ApiSchema({ name: 'PaymentAttemptSummary' })
export class PaymentAttemptSummaryDto {
	@ApiProperty({ enum: AttemptStatus, enumName: 'AttemptStatus' })
	status!: AttemptStatus

	@ApiProperty({
		type: 'string',
		nullable: true,
		example: 'expired',
		description:
			'Why the attempt failed: `timeout`, `provider_error`, `payment_failed` or `expired`.',
	})
	failureCode!: string | null
}

/** A payment as the status page shows it (the `PaymentStatusResult` schema). Only the backend decides the status. */
@ApiSchema({ name: 'PaymentStatusResult' })
export class PaymentStatusDto {
	@ApiUuid()
	paymentId!: string

	@ApiProperty({ enum: PaymentStatus, enumName: 'PaymentStatus' })
	status!: PaymentStatus

	@ApiMoney()
	amount!: Money

	@ApiProperty({ type: PaymentInvoiceDto })
	invoice!: PaymentInvoiceDto

	@ApiProperty({ type: PaymentAttemptSummaryDto, nullable: true })
	attempt!: PaymentAttemptSummaryDto | null
}
