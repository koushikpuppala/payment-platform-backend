import { ApiProperty, ApiSchema } from '@nestjs/swagger'
import { IsUUID } from 'class-validator'
import { ApiMoney, ApiUuid } from '../../../common/openapi/decorators/apiProperties.decorator.js'
import { PaymentStatus } from '../../../generated/prisma/client.js'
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
