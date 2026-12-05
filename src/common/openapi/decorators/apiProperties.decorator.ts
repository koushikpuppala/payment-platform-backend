import { applyDecorators } from '@nestjs/common'
import { ApiProperty } from '@nestjs/swagger'
import type { DocumentedOptions } from '../../../types/openapi.js'
import { MoneyDto } from '../dto/money.dto.js'

/** A UUID string field: `type: string, format: uuid`. Ids are always UUIDs (spec 0003, AC-7). */
export const ApiUuid = (options: DocumentedOptions = {}) =>
	applyDecorators(
		ApiProperty({
			type: 'string',
			format: 'uuid',
			example: '0192f4b8-2a31-7c4e-8d55-6f1f1b0a7c10',
			...options,
		}),
	)

/** A timestamp field: ISO 8601 in UTC, with milliseconds and a trailing `Z`. */
export const ApiDateTime = (options: DocumentedOptions = {}) =>
	applyDecorators(
		ApiProperty({
			type: 'string',
			format: 'date-time',
			example: '2026-12-05T10:00:00.000Z',
			...options,
		}),
	)

/** A money field: always the `Money` object, never a bare number. */
export const ApiMoney = (options: DocumentedOptions = {}) =>
	applyDecorators(ApiProperty({ type: MoneyDto, ...options }))
