import type { ArgumentMetadata } from '@nestjs/common'
import { Type } from 'class-transformer'
import { IsInt, IsString, Min, ValidateNested } from 'class-validator'
import { AppException } from '../errors/appException.js'
import { createValidationPipe } from './validation.pipe.js'

class ItemDto {
	@IsInt()
	@Min(1)
	amount!: number
}

class OrderDto {
	@IsString()
	name!: string

	@ValidateNested({ each: true })
	@Type(() => ItemDto)
	items!: ItemDto[]
}

const meta: ArgumentMetadata = { type: 'body', metatype: OrderDto }

const failure = async (value: unknown): Promise<AppException> => {
	try {
		await createValidationPipe().transform(value, meta)
	} catch (error) {
		return error as AppException
	}

	throw new Error('expected the pipe to refuse the value')
}

describe('validation pipe', () => {
	it('gives one entry per failed field, with dotted paths and numeric array indexes', async () => {
		const error = await failure({ name: 5, items: [{ amount: 1 }, { amount: 0 }] })

		expect(error).toBeInstanceOf(AppException)
		expect(error.code).toBe('VALIDATION_FAILED')
		expect(error.errors).toEqual([
			{ field: 'name', message: 'name must be a string' },
			{ field: 'items.1.amount', message: 'amount must not be less than 1' },
		])
	})

	it('uses the first entry as the top level message', async () => {
		const error = await failure({ name: 5, items: [] })

		expect(error.message).toBe('name must be a string')
	})

	it('names a rejected extra field by its property name', async () => {
		const error = await failure({ name: 'x', items: [], surprise: true })

		expect(error.errors).toEqual([
			{ field: 'surprise', message: 'property surprise should not exist' },
		])
	})
})
