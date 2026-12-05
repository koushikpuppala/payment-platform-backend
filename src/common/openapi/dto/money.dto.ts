import { ApiProperty, ApiSchema } from '@nestjs/swagger'
import { Currency } from '../../../generated/prisma/client.js'

/** Money in the API (the `Money` schema): minor units as an integer, plus the currency. Never a float. */
@ApiSchema({ name: 'Money' })
export class MoneyDto {
	@ApiProperty({
		type: 'integer',
		format: 'int64',
		example: 150000,
		description: 'Minor units: paise for INR, cents for USD. 150000 is 1500.00 rupees.',
	})
	amount!: number

	@ApiProperty({ enum: Object.values(Currency), enumName: 'Currency', example: 'INR' })
	currency!: Currency
}
