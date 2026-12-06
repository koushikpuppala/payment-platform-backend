import { ApiProperty, ApiSchema } from '@nestjs/swagger'
import { ApiUuid } from '../../../common/openapi/decorators/apiProperties.decorator.js'

/** What a reconcile found (the `ReconcileResult` schema). */
@ApiSchema({ name: 'ReconcileResult' })
export class ReconcileResultDto {
	@ApiProperty({
		enum: ['nothing_to_do', 'no_reference', 'paid', 'pending', 'expired', 'failed'],
		description:
			'`nothing_to_do`: the attempt is already settled. `no_reference`: it never reached the provider. Otherwise what the provider said.',
	})
	result!: string

	@ApiUuid()
	paymentId!: string

	@ApiUuid()
	attemptId!: string
}
