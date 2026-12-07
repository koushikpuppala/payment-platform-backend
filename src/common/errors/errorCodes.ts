import type { ErrorCode, ErrorCodeEntry } from '../../types/errors.js'

/**
 * The error code registry (spec 0003). Every error body carries one of these codes, and the status is
 * always the registry's status for that code, so the two can never disagree. A feature adds its own domain
 * codes here, in the same pull request as the route that throws them.
 */
export const ERROR_CODES = {
	VALIDATION_FAILED: { status: 400 },
	BAD_REQUEST: { status: 400 },
	IDEMPOTENCY_KEY_REQUIRED: { status: 400 },
	IDEMPOTENCY_KEY_INVALID: { status: 400 },
	WEBHOOK_SIGNATURE_INVALID: { status: 400 },
	TOKEN_INVALID: { status: 400 },
	UNAUTHORIZED: { status: 401 },
	INVALID_CREDENTIALS: { status: 401 },
	INVALID_REFRESH_TOKEN: { status: 401 },
	FORBIDDEN: { status: 403 },
	ACCOUNT_SUSPENDED: { status: 403 },
	NOT_FOUND: { status: 404 },
	BRANCH_NOT_FOUND: { status: 404 },
	CONFLICT: { status: 409 },
	EMAIL_TAKEN: { status: 409 },
	IDEMPOTENCY_KEY_IN_FLIGHT: { status: 409 },
	INVOICE_NOT_PAYABLE: { status: 409 },
	EMAIL_ALREADY_VERIFIED: { status: 409 },
	BRANCH_INACTIVE: { status: 409 },
	VERSION_CONFLICT: { status: 409 },
	JOB_CHANGED: { status: 409 },
	JOB_ALREADY_COMPLETED: { status: 409 },
	JOB_NOT_OPEN: { status: 409 },
	DEVICE_ALREADY_INSTALLED: { status: 409 },
	PAYLOAD_TOO_LARGE: { status: 413 },
	UNSUPPORTED_MEDIA_TYPE: { status: 415 },
	UNPROCESSABLE: { status: 422 },
	IDEMPOTENCY_KEY_REUSED: { status: 422 },
	ROLE_NOT_ALLOWED: { status: 422 },
	CURRENT_PASSWORD_WRONG: { status: 422 },
	REFUND_EXCEEDS_REFUNDABLE: { status: 422 },
	RATE_LIMITED: { status: 429 },
	INTERNAL_ERROR: { status: 500 },
	GATEWAY_ERROR: { status: 502 },
	SERVICE_UNAVAILABLE: { status: 503 },
	GATEWAY_TIMEOUT: { status: 504 },
} as const satisfies Record<string, ErrorCodeEntry>

/** All codes, in registry order. The OpenAPI `ErrorCode` enum is built from this. */
export const ERROR_CODE_LIST = Object.keys(ERROR_CODES) as ErrorCode[]

// The general code for a status, used for a Nest exception that did not come with a code of its own
// (`NotFoundException` gives NOT_FOUND). A status that is not listed falls back below.
const CODE_FOR_STATUS: Record<number, ErrorCode> = {
	400: 'BAD_REQUEST',
	401: 'UNAUTHORIZED',
	403: 'FORBIDDEN',
	404: 'NOT_FOUND',
	409: 'CONFLICT',
	413: 'PAYLOAD_TOO_LARGE',
	415: 'UNSUPPORTED_MEDIA_TYPE',
	422: 'UNPROCESSABLE',
	429: 'RATE_LIMITED',
	500: 'INTERNAL_ERROR',
	503: 'SERVICE_UNAVAILABLE',
}

/**
 * The registry code for an HTTP status. A status with no entry (405, 406 and so on) becomes BAD_REQUEST
 * when it is below 500 and INTERNAL_ERROR otherwise, and the answer then carries that code's status.
 */
export const codeForStatus = (status: number): ErrorCode =>
	CODE_FOR_STATUS[status] ?? (status >= 500 ? 'INTERNAL_ERROR' : 'BAD_REQUEST')
