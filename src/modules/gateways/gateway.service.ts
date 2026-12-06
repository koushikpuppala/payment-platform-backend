import { Injectable } from '@nestjs/common'
import { AppException } from '../../common/errors/appException.js'
import type { Gateway, GatewayConfig, GatewayHealth } from '../../generated/prisma/client.js'
import { PaginationService } from '../../common/service/pagination.service.js'
import { toOrderBy } from '../../common/utils/sort.js'
import { DatabaseService } from '../../database/database.service.js'
import type { Paginated } from '../../types/api.js'
import type { AuthContext } from '../../types/auth.js'
import { AuditLogService } from '../auditLog/auditLog.service.js'
import type { GatewayConfigDto, UpdateGatewayDto } from './dto/gatewayConfig.dto.js'
import type { QueryGatewayDto } from './dto/queryGateway.dto.js'
import { GatewayRegistry } from './gatewayRegistry.js'

@Injectable()
export class GatewayService {
	constructor(
		private readonly db: DatabaseService,
		private readonly pagination: PaginationService,
		private readonly audit: AuditLogService,
		private readonly registry: GatewayRegistry,
	) {}

	/** The gateway configs with their health, field by field, so a new column never reaches a client by accident. */
	async list(query: QueryGatewayDto): Promise<Paginated<GatewayConfigDto>> {
		const window = this.pagination.resolve(query)
		const [rows, total, health] = await this.db.$transaction([
			this.db.gatewayConfig.findMany({
				orderBy: toOrderBy(query.sort, 'gateway'),
				skip: window.skip,
				take: window.take,
			}),
			this.db.gatewayConfig.count(),
			this.db.gatewayHealth.findMany(),
		])
		const byGateway = new Map(health.map(row => [row.gateway, row]))

		return this.pagination.build(
			rows.map(row => this.toDto(row, byGateway.get(row.gateway))),
			total,
			window,
		)
	}

	/**
	 * Turns a gateway on or off and sets its weight (spec 0008 B-AC-1), with one audit row in the same transaction.
	 * A gateway with no provider keys here cannot be enabled, and the last enabled gateway cannot be switched off.
	 */
	async update(
		auth: AuthContext,
		gateway: Gateway,
		dto: UpdateGatewayDto,
	): Promise<GatewayConfigDto> {
		if (dto.enabled && dto.weight === 0)
			throw new AppException('UNPROCESSABLE', 'An enabled gateway needs a weight above 0.')

		if (!dto.enabled && dto.weight !== 0)
			throw new AppException('UNPROCESSABLE', 'A disabled gateway has a weight of 0.')

		if (dto.enabled && !this.registry.has(gateway))
			throw new AppException('UNPROCESSABLE', 'This gateway has no provider keys on this server.')

		return this.audit
			.recordChange(
				async tx => {
					const before = await tx.gatewayConfig.findUniqueOrThrow({ where: { gateway } })

					if (!dto.enabled) {
						const others = await tx.gatewayConfig.count({
							where: { enabled: true, gateway: { not: gateway } },
						})

						if (others === 0)
							throw new AppException(
								'UNPROCESSABLE',
								'The last enabled gateway cannot be switched off.',
							)
					}

					const after = await tx.gatewayConfig.update({
						where: { gateway },
						data: { enabled: dto.enabled, weight: dto.weight, updatedById: auth.userId },
					})
					// Saving the settings is the admin saying "try it again": a down gateway starts clean.
					await tx.gatewayHealth.updateMany({
						where: { gateway },
						data: { status: 'HEALTHY', consecutiveFailures: 0 },
					})
					const health = await tx.gatewayHealth.findUnique({ where: { gateway } })

					return { before, dto: this.toDto(after, health ?? undefined) }
				},
				({ before, dto: result }) => ({
					action: 'UPDATE',
					entity: 'gateway_config',
					entityId: before.id,
					oldData: { gateway, enabled: before.enabled, weight: before.weight },
					newData: { gateway, enabled: result.enabled, weight: result.weight },
				}),
			)
			.then(result => result.dto)
	}

	private toDto(row: GatewayConfig, health?: GatewayHealth): GatewayConfigDto {
		return {
			gateway: row.gateway,
			enabled: row.enabled,
			weight: row.weight,
			available: this.registry.has(row.gateway),
			health: {
				status: health?.status ?? 'HEALTHY',
				consecutiveFailures: health?.consecutiveFailures ?? 0,
				lastErrorCode: health?.lastErrorCode ?? null,
				lastSuccessAt: health?.lastSuccessAt?.toISOString() ?? null,
				lastFailureAt: health?.lastFailureAt?.toISOString() ?? null,
			},
		}
	}
}
