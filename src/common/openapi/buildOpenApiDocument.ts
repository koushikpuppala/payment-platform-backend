import type { INestApplication } from '@nestjs/common'
import { DocumentBuilder, type OpenAPIObject, SwaggerModule } from '@nestjs/swagger'
import type { OperationObject } from '../../types/openapi.js'
import { ErrorResponseDto, FieldErrorDto } from './dto/errorResponse.dto.js'
import { MoneyDto } from './dto/money.dto.js'
import { PaginationMetaDto } from './dto/pagination.dto.js'
import {
	API_KEY_HEADER,
	API_VERSION,
	BEARER_SCHEME,
	IDEMPOTENT_REPLAYED_HEADER,
	X_IDEMPOTENT,
} from './openapi.constants.js'
import { sortKeys } from './sortKeys.js'

const ERROR_RESPONSE = { $ref: '#/components/schemas/ErrorResponse' }

// The operations of a path item. A path item also holds `parameters` and text fields, which are not operations.
const operationsOf = (document: OpenAPIObject): OperationObject[] =>
	Object.values(document.paths)
		.flatMap(item => Object.values(item))
		.filter(
			(value): value is OperationObject =>
				typeof value === 'object' &&
				value !== null &&
				!Array.isArray(value) &&
				'responses' in value,
		)

// A route that takes input can always answer 400. Only the finished operation shows whether it takes
// input, so this runs here and not in a decorator.
const addValidationErrors = (document: OpenAPIObject) => {
	for (const operation of operationsOf(document)) {
		const takesInput = Boolean(operation.parameters?.length) || Boolean(operation.requestBody)

		if (takesInput && !operation.responses['400'])
			operation.responses['400'] = {
				description: 'The request failed validation.',
				content: { 'application/json': { schema: ERROR_RESPONSE } },
			}
	}
}

// A route marked `@IdempotentRoute()` can answer a retry with the stored answer and this header.
const addReplayedHeader = (document: OpenAPIObject) => {
	for (const operation of operationsOf(document)) {
		if (!(X_IDEMPOTENT in operation)) continue

		for (const [status, response] of Object.entries(operation.responses))
			if (status.startsWith('2') && 'description' in response)
				response.headers = {
					...response.headers,
					[IDEMPOTENT_REPLAYED_HEADER]: {
						description:
							'Set to `true` when this is the stored answer of an earlier request with the same key.',
						schema: { type: 'string', example: 'true' },
					},
				}
	}
}

/**
 * Builds the OpenAPI document from the controllers and DTOs of a running Nest app. The one function the
 * generator script, the Swagger page and the tests all use, so they can never disagree. The result is stable
 * byte for byte: keys are sorted, nothing holds a timestamp, and `info.version` is a fixed constant.
 */
export const buildOpenApiDocument = (app: INestApplication): OpenAPIObject => {
	const config = new DocumentBuilder()
		.setTitle('Payment Platform API')
		.setDescription(
			'The backend of the payment handling platform. This document is generated from the code: do not edit it by hand.',
		)
		.setVersion(API_VERSION)
		.addApiKey({ type: 'apiKey', in: 'header', name: API_KEY_HEADER }, API_KEY_HEADER)
		.addBearerAuth({ type: 'http', scheme: 'bearer', bearerFormat: 'token' }, BEARER_SCHEME)
		.addSecurityRequirements(API_KEY_HEADER)
		.build()

	const document = SwaggerModule.createDocument(app, config, {
		// Schemas every client needs, even before a route uses them.
		extraModels: [ErrorResponseDto, FieldErrorDto, MoneyDto, PaginationMetaDto],
		// AuditLog_list, not AuditLogController_list.
		operationIdFactory: (controller, method) =>
			`${controller.replace(/Controller$/, '')}_${method}`,
	})

	// Clients use their own BACKEND_URL, so the document names no server.
	delete document.servers

	addValidationErrors(document)
	addReplayedHeader(document)

	return sortKeys(document)
}
