import { ApiProperty, ApiPropertyOptional, ApiSchema } from '@nestjs/swagger'
import { ERROR_CODE_LIST } from '../../errors/errorCodes.js'
import type { ErrorCode } from '../../../types/errors.js'

/** One failed field of a request (the `FieldError` schema). */
@ApiSchema({ name: 'FieldError' })
export class FieldErrorDto {
	@ApiProperty({ example: 'items.0.amount', description: 'Dotted path of the field that failed.' })
	field!: string

	@ApiProperty({ example: 'amount must not be less than 1' })
	message!: string
}

/** The body of every error answer (the `ErrorResponse` schema). */
@ApiSchema({ name: 'ErrorResponse' })
export class ErrorResponseDto {
	@ApiProperty({
		example: 'limit must not be greater than 100',
		description: 'Safe to show a person.',
	})
	message!: string

	@ApiProperty({ type: 'boolean', example: true, description: 'Always true on an error.' })
	error!: boolean

	@ApiProperty({
		enum: ERROR_CODE_LIST,
		enumName: 'ErrorCode',
		example: 'VALIDATION_FAILED',
		description:
			'Stable code a client can switch on. Keep a default branch: new codes are added over time.',
	})
	code!: ErrorCode

	@ApiPropertyOptional({
		type: [FieldErrorDto],
		description: 'Only on VALIDATION_FAILED: one entry per failed constraint.',
	})
	errors?: FieldErrorDto[]

	@ApiProperty({ type: 'integer', example: 400 })
	statusCode!: number

	@ApiProperty({ type: 'string', format: 'date-time', example: '2026-12-05T10:00:00.000Z' })
	timestamp!: string

	@ApiProperty({ example: 'GET /api/v1/audit-logs?limit=500' })
	endpoint!: string

	@ApiPropertyOptional({
		example: 'Xk2p9f0aLq',
		description: 'Also sent as the `x-request-id` header.',
	})
	requestId?: string
}
