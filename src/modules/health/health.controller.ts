import { Controller, Get, VERSION_NEUTRAL } from '@nestjs/common'
import { SkipThrottle } from '@nestjs/throttler'
import { Message } from '../../common/decorators/message.decorator.js'
import { Public } from '../../common/decorators/public.decorator.js'
import { HealthService } from './health.service.js'

/** Health checks live at /api/health, outside the /v1 prefix, and need neither an API key nor a rate limit. */
@Public()
@SkipThrottle()
@Controller({ path: 'health', version: VERSION_NEUTRAL })
export class HealthController {
	constructor(private readonly health: HealthService) {}

	/** Liveness: answers as long as the process runs. Cheap and free of dependencies, the Docker HEALTHCHECK calls it. */
	@Get()
	@Message('Service is alive.')
	live() {
		return { status: 'ok' as const }
	}

	/** Readiness: also checks PostgreSQL and Redis. Use it for load balancers and deploy checks. */
	@Get('ready')
	@Message('Service is ready.')
	ready() {
		return this.health.ready()
	}
}
