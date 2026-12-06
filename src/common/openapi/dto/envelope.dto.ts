import { ApiProperty, ApiPropertyOptional, ApiSchema } from '@nestjs/swagger'
import { PaginationMetaDto } from './pagination.dto.js'

/** The fields every success answer has. A concrete `<Name>Envelope` schema adds the typed `result`. */
export class EnvelopeBaseDto {
	@ApiProperty({ example: 'Audit logs fetched successfully.' })
	message!: string

	@ApiProperty({ type: 'integer', example: 200 })
	statusCode!: number

	@ApiProperty({ type: 'string', format: 'date-time', example: '2026-12-05T10:00:00.000Z' })
	timestamp!: string

	@ApiProperty({ example: 'GET /api/v1/audit-logs' })
	endpoint!: string

	@ApiPropertyOptional({
		example: 'Xk2p9f0aLq',
		description: 'Also sent as the `x-request-id` header.',
	})
	requestId?: string
}

/** The extra fields of a list answer. */
export class PageEnvelopeBaseDto extends EnvelopeBaseDto {
	@ApiProperty({ type: 'integer', example: 20, description: 'Equals `pagination.total`.' })
	count!: number

	@ApiProperty({ type: PaginationMetaDto })
	pagination!: PaginationMetaDto
}

/** A success answer with nothing to return: `result` is always `null` (the `NullEnvelope` schema). */
@ApiSchema({ name: 'NullEnvelope' })
export class NullEnvelopeDto extends EnvelopeBaseDto {
	@ApiProperty({ type: 'string', nullable: true, enum: [null], example: null })
	result!: null
}
