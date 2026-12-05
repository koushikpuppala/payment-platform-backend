import { ValidationPipe } from '@nestjs/common'
import type { ValidationError } from 'class-validator'
import type { FieldError } from '../../types/errors.js'
import { AppException } from '../errors/appException.js'

/**
 * Flattens class-validator's tree into one entry per failed constraint, in class-validator order. A nested
 * property gets a dotted path (`items.0.amount`: array indexes are plain numbers), and a rejected extra field
 * is named by its own property name.
 */
export const toFieldErrors = (errors: ValidationError[], parent = ''): FieldError[] =>
	errors.flatMap(error => {
		const field = parent ? `${parent}.${error.property}` : error.property
		const own = Object.values(error.constraints ?? {}).map(message => ({ field, message }))

		return [...own, ...toFieldErrors(error.children ?? [], field)]
	})

/** The one validation pipe of the app: checks bodies and queries against their DTO, unknown fields rejected. */
export const createValidationPipe = () =>
	new ValidationPipe({
		transform: true,
		whitelist: true,
		forbidNonWhitelisted: true,
		exceptionFactory: errors => {
			const list = toFieldErrors(errors)

			// The top level message is the first entry's, so a client that shows only `message` still sees a reason.
			return new AppException('VALIDATION_FAILED', list[0]?.message ?? 'Validation failed.', list)
		},
	})
