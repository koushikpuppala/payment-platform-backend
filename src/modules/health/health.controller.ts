import { Controller, Get, VERSION_NEUTRAL } from '@nestjs/common'
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger'
import { SkipThrottle } from '@nestjs/throttler'
import { Message } from '../../common/decorators/message.decorator.js'
import { Public } from '../../common/decorators/public.decorator.js'
import { ApiEnvelope } from '../../common/openapi/decorators/apiEnvelope.decorator.js'
import { ApiStandardErrors } from '../../common/openapi/decorators/apiStandardErrors.decorator.js'
import { ErrorResponseDto } from '../../common/openapi/dto/errorResponse.dto.js'
import { HealthStatusDto, ReadinessDto } from './dto/health.dto.js'
import { HealthService } from './health.service.js'

/** Health checks live at /api/health, outside the /v1 prefix, and need neither an API key nor a rate limit. */
@Public()
@SkipThrottle()
@ApiTags('Health')
@Controller({ path: 'health', version: VERSION_NEUTRAL })
export class HealthController {
	constructor(private readonly health: HealthService) {}

	/** Liveness: answers as long as the process runs. Cheap and free of dependencies, the Docker HEALTHCHECK calls it. */
	@Get()
	@Message('Service is alive.')
	@ApiOperation({
		summary: 'Liveness',
		description: 'Answers as long as the process runs. No dependencies.',
	})
	@ApiEnvelope(HealthStatusDto)
	@ApiStandardErrors({ public: true, unthrottled: true })
	live() {
		return { status: 'ok' as const }
	}

	/** Readiness: also checks PostgreSQL and Redis. Use it for load balancers and deploy checks. */
	@Get('ready')
	@Message('Service is ready.')
	@ApiOperation({ summary: 'Readiness', description: 'Also checks PostgreSQL and Redis.' })
	@ApiEnvelope(ReadinessDto)
	@ApiResponse({
		status: 503,
		description: 'A dependency is down.',
		type: ErrorResponseDto,
		headers: {
			'Retry-After': {
				description: 'Seconds to wait before trying again.',
				schema: { type: 'integer' },
			},
		},
	})
	@ApiStandardErrors({ public: true, unthrottled: true })
	ready() {
		return this.health.ready()
	}
}
