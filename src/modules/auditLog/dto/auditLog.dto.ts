import { ApiProperty, ApiSchema } from '@nestjs/swagger'
import { ApiDateTime, ApiUuid } from '../../../common/openapi/decorators/apiProperties.decorator.js'
import { AuditAction } from '../../../generated/prisma/client.js'

/** One audit log entry as the API shows it (the `AuditLog` schema). `userAgent` is never part of it. */
@ApiSchema({ name: 'AuditLog' })
export class AuditLogDto {
	@ApiUuid()
	id!: string

	@ApiProperty({ enum: AuditAction, enumName: 'AuditAction' })
	action!: AuditAction

	@ApiProperty({ example: 'invoice', description: 'What kind of thing changed.' })
	entity!: string

	@ApiProperty({ description: 'Which one changed.' })
	entityId!: string

	@ApiProperty({
		type: 'object',
		additionalProperties: true,
		nullable: true,
		description:
			'The values before the change. Null for a create. Money inside is a decimal string.',
	})
	oldData!: Record<string, unknown> | null

	@ApiProperty({
		type: 'object',
		additionalProperties: true,
		nullable: true,
		description:
			'The values after the change. Null for a delete. Money inside is a decimal string.',
	})
	newData!: Record<string, unknown> | null

	@ApiProperty({
		type: 'string',
		nullable: true,
		example: 'api-key',
		description: 'Who made the change.',
	})
	actor!: string | null

	@ApiProperty({ type: 'string', nullable: true, example: '203.0.113.7' })
	ipAddress!: string | null

	@ApiProperty({ type: 'string', nullable: true, example: 'Xk2p9f0aLq' })
	requestId!: string | null

	@ApiDateTime()
	createdAt!: string
}
