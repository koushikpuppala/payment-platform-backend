import { applyDecorators, type Type } from '@nestjs/common'
import {
	ApiExtension,
	ApiExtraModels,
	ApiProperty,
	ApiResponse,
	ApiSchema,
	DECORATORS,
} from '@nestjs/swagger'
import type { SchemaMetadata } from '../../../types/openapi.js'
import { EnvelopeBaseDto, NullEnvelopeDto, PageEnvelopeBaseDto } from '../dto/envelope.dto.js'
import { PaginationMetaDto } from '../dto/pagination.dto.js'
import { X_PAGINATED } from '../openapi.constants.js'

// One concrete schema per payload, so a client sees `AuditLogPageEnvelope` and not an anonymous `allOf`.
// Built once per name, because the same payload is used by more than one route.
const envelopes = new Map<string, Type>()

// The payload's schema name: the name its `@ApiSchema` gives it, else its class name.
const schemaNameOf = (payload: Type): string => {
	const named: SchemaMetadata[] | undefined = Reflect.getMetadata(DECORATORS.API_SCHEMA, payload)

	return named?.[0]?.name ?? payload.name
}

const envelopeFor = (payload: Type, paged: boolean): Type => {
	const name = `${schemaNameOf(payload)}${paged ? 'Page' : ''}Envelope`
	const known = envelopes.get(name)

	if (known) return known

	const Envelope = class extends (paged ? PageEnvelopeBaseDto : EnvelopeBaseDto) {}

	ApiProperty({ type: payload, isArray: paged })(Envelope.prototype, 'result')
	ApiSchema({ name })(Envelope)
	envelopes.set(name, Envelope)

	return Envelope
}

/**
 * Documents a success answer: the standard envelope with `result` typed as `payload`.
 * Pass the status when it is not 200 (a POST that creates answers 201).
 */
export const ApiEnvelope = (payload: Type, status = 200) =>
	applyDecorators(
		ApiExtraModels(payload),
		ApiResponse({ status, description: 'Success.', type: envelopeFor(payload, false) }),
	)

/**
 * Documents a list answer: the envelope with `result` an array of `payload`, plus `count` and `pagination`.
 * It also marks the operation `x-paginated`, so the contract test can check it lists `page`, `limit` and `sort`.
 */
export const ApiPaginatedEnvelope = (payload: Type) =>
	applyDecorators(
		ApiExtraModels(payload, PaginationMetaDto),
		ApiResponse({ status: 200, description: 'Success.', type: envelopeFor(payload, true) }),
		ApiExtension(X_PAGINATED, true),
	)

/**
 * Documents a success answer whose `result` is always `null` (sign out): the standard envelope, with the
 * `NullEnvelope` schema. Pass the status when it is not 200.
 */
export const ApiNullEnvelope = (status = 200) =>
	ApiResponse({ status, description: 'Success. `result` is always null.', type: NullEnvelopeDto })
