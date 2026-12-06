import { ApiPropertyOptional } from '@nestjs/swagger'
import { Transform, type TransformFnParams } from 'class-transformer'
import { IsEnum, IsIn, IsOptional, IsString, Length, Equals, MaxLength } from 'class-validator'
import { DateRangeQueryDto } from '../../../common/dto/dateRangeQuery.dto.js'
import { withDescending } from '../../../common/utils/sort.js'
import { Gateway, PaymentStatus } from '../../../generated/prisma/client.js'

/** What the payment list may be sorted by. `status` follows the enum order (pending, paid, failed, cancelled). */
export const PAYMENT_SORTS = withDescending(['createdAt', 'status'] as const)

const toTrue = ({ value }: TransformFnParams) => (value === 'true' ? true : value)

/** The query string of GET /api/v1/payments. Filters combine with AND and never widen the caller's scope. */
export class QueryPaymentDto extends DateRangeQueryDto {
	@ApiPropertyOptional({ enum: PAYMENT_SORTS, default: '-createdAt' })
	@IsOptional()
	@IsIn(PAYMENT_SORTS)
	sort?: (typeof PAYMENT_SORTS)[number]

	@ApiPropertyOptional({ enum: PaymentStatus, enumName: 'PaymentStatus' })
	@IsOptional()
	@IsEnum(PaymentStatus)
	status?: PaymentStatus

	@ApiPropertyOptional({
		enum: Gateway,
		enumName: 'Gateway',
		description: 'Payments with an attempt on this gateway.',
	})
	@IsOptional()
	@IsEnum(Gateway)
	gateway?: Gateway

	@ApiPropertyOptional({ maxLength: 16, example: 'MAIN', description: 'A branch code, exactly.' })
	@IsOptional()
	@IsString()
	@MaxLength(16)
	branch?: string

	@ApiPropertyOptional({ maxLength: 50, description: 'Invoice number, exact, any letter case.' })
	@IsOptional()
	@IsString()
	@MaxLength(50)
	invoiceNumber?: string

	@ApiPropertyOptional({
		maxLength: 200,
		description: 'Matches any attempt of the payment, exactly.',
	})
	@IsOptional()
	@IsString()
	@MaxLength(200)
	providerReference?: string

	@ApiPropertyOptional({
		minLength: 2,
		maxLength: 100,
		description: 'Part of the customer name or email, any letter case.',
	})
	@IsOptional()
	@IsString()
	@Length(2, 100)
	customer?: string

	@ApiPropertyOptional({
		type: 'boolean',
		description: 'Only `true` is accepted: payments with at least one failed attempt.',
	})
	@IsOptional()
	@Transform(toTrue)
	@Equals(true)
	hasFailedAttempt?: true
}
