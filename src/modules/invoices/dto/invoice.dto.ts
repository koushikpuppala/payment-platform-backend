import { ApiProperty, ApiSchema } from '@nestjs/swagger'
import {
	ApiDateTime,
	ApiMoney,
	ApiUuid,
} from '../../../common/openapi/decorators/apiProperties.decorator.js'
import { InvoiceStatus } from '../../../generated/prisma/client.js'
import type { Money } from '../../../types/money.js'

/** One invoice in a list (the `InvoiceSummary` schema). */
@ApiSchema({ name: 'InvoiceSummary' })
export class InvoiceSummaryDto {
	@ApiUuid()
	id!: string

	@ApiProperty({ example: 'INV-2026-0001' })
	number!: string

	@ApiProperty({ enum: InvoiceStatus, enumName: 'InvoiceStatus' })
	status!: InvoiceStatus

	@ApiDateTime()
	issuedAt!: string

	@ApiDateTime({ nullable: true })
	dueAt!: string | null

	@ApiMoney()
	total!: Money

	@ApiMoney({
		description:
			'What is still owed: total minus allocated minus credited. 0 unless the invoice is open.',
	})
	outstanding!: Money
}

/** One line of an invoice (the `InvoiceItem` schema). Its money has the invoice's currency. */
@ApiSchema({ name: 'InvoiceItem' })
export class InvoiceItemDto {
	@ApiUuid()
	id!: string

	@ApiProperty({ example: 'Annual maintenance plan' })
	description!: string

	@ApiProperty({ type: 'integer', example: 1 })
	quantity!: number

	@ApiMoney()
	unitAmount!: Money

	@ApiMoney()
	amount!: Money
}

/** The service an invoice is for (the `InvoiceServiceReference` schema). */
@ApiSchema({ name: 'InvoiceServiceReference' })
export class InvoiceServiceReferenceDto {
	@ApiProperty({ example: 'ACC-1001' })
	code!: string

	@ApiProperty({ example: 'Annual maintenance' })
	label!: string
}

/** One invoice with its items (the `InvoiceDetail` schema). */
@ApiSchema({ name: 'InvoiceDetail' })
export class InvoiceDetailDto extends InvoiceSummaryDto {
	@ApiMoney()
	allocated!: Money

	@ApiMoney()
	credited!: Money

	@ApiProperty({ type: InvoiceServiceReferenceDto, nullable: true })
	serviceReference!: InvoiceServiceReferenceDto | null

	@ApiProperty({ type: [InvoiceItemDto] })
	items!: InvoiceItemDto[]
}
