import { ApiProperty, ApiPropertyOptional, ApiSchema } from '@nestjs/swagger'
import { IsEnum, IsInt, IsOptional, IsUUID, Max, Min } from 'class-validator'
import { PageQueryDto } from '../../../common/dto/pageQuery.dto.js'
import {
	ApiDateTime,
	ApiMoney,
	ApiUuid,
} from '../../../common/openapi/decorators/apiProperties.decorator.js'
import { withDescending } from '../../../common/utils/sort.js'
import { RefundReason, RefundStatus } from '../../../generated/prisma/client.js'
import type { Money } from '../../../types/money.js'
import { IsIn } from 'class-validator'

/** A refund (the `Refund` schema). */
@ApiSchema({ name: 'Refund' })
export class RefundDto {
	@ApiUuid()
	id!: string

	@ApiUuid()
	paymentId!: string

	@ApiUuid()
	attemptId!: string

	@ApiMoney()
	amount!: Money

	@ApiProperty({ enum: RefundStatus, enumName: 'RefundStatus' })
	status!: RefundStatus

	@ApiProperty({ enum: RefundReason, enumName: 'RefundReason' })
	reason!: RefundReason

	@ApiProperty({ type: 'string', nullable: true, example: 'refund_refused' })
	failureCode!: string | null

	@ApiDateTime()
	createdAt!: string

	@ApiDateTime({ nullable: true })
	completedAt!: string | null
}

/** The body of `POST /api/v1/refunds`. */
@ApiSchema({ name: 'CreateRefundRequest' })
export class CreateRefundDto {
	@ApiUuid()
	@IsUUID()
	paymentId!: string

	@ApiUuid({ description: 'The succeeded attempt to refund.' })
	@IsUUID()
	attemptId!: string

	@ApiProperty({
		type: 'integer',
		minimum: 1,
		description: 'In minor units (paise, cents). At most what is still refundable on the attempt.',
	})
	@IsInt()
	@Min(1)
	@Max(Number.MAX_SAFE_INTEGER)
	amount!: number

	@ApiProperty({
		enum: RefundReason,
		enumName: 'RefundReason',
		description:
			'`EXCESS_COLLECTION` refunds money collected beyond the invoice. The others reverse part of what was allocated to the invoice.',
	})
	@IsEnum(RefundReason)
	reason!: RefundReason
}

export const REFUND_SORTS = withDescending(['createdAt', 'status'] as const)

/** The query string of GET /api/v1/refunds. */
export class QueryRefundDto extends PageQueryDto {
	@ApiPropertyOptional({ enum: REFUND_SORTS, default: '-createdAt' })
	@IsOptional()
	@IsIn(REFUND_SORTS)
	sort?: (typeof REFUND_SORTS)[number]

	@ApiPropertyOptional({ enum: RefundStatus, enumName: 'RefundStatus' })
	@IsOptional()
	@IsEnum(RefundStatus)
	status?: RefundStatus

	@ApiPropertyOptional({ format: 'uuid' })
	@IsOptional()
	@IsUUID()
	paymentId?: string
}
