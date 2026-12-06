import {
	Body,
	Controller,
	Delete,
	Get,
	Param,
	ParseUUIDPipe,
	Patch,
	Post,
	type RawBodyRequest,
	Query,
	Req,
} from '@nestjs/common'
import { ApiResponse } from '@nestjs/swagger'
import { SkipThrottle } from '@nestjs/throttler'
import type { Request } from 'express'
import { IdempotencyKey } from '../../src/common/decorators/idempotencyKey.decorator.js'
import { IdempotentRoute } from '../../src/common/decorators/idempotentRoute.decorator.js'
import { AnySignedInUser } from '../../src/common/decorators/anySignedInUser.decorator.js'
import { Public } from '../../src/common/decorators/public.decorator.js'
import { ProbeDto, ProbeQueryDto } from './probe.dto.js'
import { ProbeService } from './probe.service.js'

/** Test only. Routes under /api/v1/probe: one protected read, audited writes, and a webhook shaped route. */
// Every probe route needs a signed in user, whatever the role (the routes marked @Public() below stay open).
@Controller('probe')
@AnySignedInUser()
export class ProbeController {
	constructor(private readonly probes: ProbeService) {}

	@Get()
	list(@Query() _query: ProbeQueryDto) {
		return { ok: true }
	}

	@Post()
	create(@Body() dto: ProbeDto) {
		return this.probes.create(dto.title)
	}

	@Patch(':id')
	update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ProbeDto) {
		return this.probes.update(id, dto.title)
	}

	@Delete(':id')
	remove(@Param('id', ParseUUIDPipe) id: string) {
		return this.probes.remove(id)
	}

	/** Test only: a money moving route shape. Echoes the checked key, so a test can see the guard ran first. */
	@Post('idempotent')
	@ApiResponse({ status: 201, description: 'Created.' })
	@IdempotentRoute()
	idempotent(@Body() dto: ProbeDto, @IdempotencyKey() key: string) {
		return { key, title: dto.title }
	}

	/** Test only: always crashes, so a test can see the 500 body. */
	@Get('crash')
	crash(): never {
		throw new Error('relation "secret_table" does not exist')
	}

	/**
	 * Shaped like a webhook route: open (the signature is the guard), not rate limited, no `@Body()` DTO, and
	 * it reads the exact bytes the sender posted. Returns them as base64 so a test can compare byte by byte.
	 */
	@Public()
	@SkipThrottle()
	@Post('raw')
	raw(@Req() req: RawBodyRequest<Request>) {
		return { base64: req.rawBody?.toString('base64') ?? null }
	}
}
