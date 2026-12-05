import { HttpException } from '@nestjs/common'
import type { ErrorCode, FieldError } from '../../types/errors.js'
import { ERROR_CODES } from './errorCodes.js'

/**
 * Throw this for every refusal that has a code of its own:
 *   throw new AppException('REFUND_EXCEEDS_COLLECTED', 'The refund is larger than what was collected.')
 * It takes only a key of `ERROR_CODES`, so an unknown code does not compile, and the status is the registry's.
 */
export class AppException extends HttpException {
	constructor(
		readonly code: ErrorCode,
		message: string,
		readonly errors?: FieldError[],
	) {
		super({ code, message, errors }, ERROR_CODES[code].status)
	}
}
