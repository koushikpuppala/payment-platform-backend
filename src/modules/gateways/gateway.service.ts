import { Injectable } from '@nestjs/common'
import { PaginationService } from '../../common/service/pagination.service.js'
import { toOrderBy } from '../../common/utils/sort.js'
import { DatabaseService } from '../../database/database.service.js'
import type { Paginated } from '../../types/api.js'
import type { GatewayConfigDto } from './dto/gatewayConfig.dto.js'
import type { QueryGatewayDto } from './dto/queryGateway.dto.js'

@Injectable()
export class GatewayService {
	constructor(
		private readonly db: DatabaseService,
		private readonly pagination: PaginationService,
	) {}

	/** The gateway configs, field by field, so a new column never reaches a client by accident. */
	async list(query: QueryGatewayDto): Promise<Paginated<GatewayConfigDto>> {
		const window = this.pagination.resolve(query)
		const [rows, total] = await this.db.$transaction([
			this.db.gatewayConfig.findMany({
				orderBy: toOrderBy(query.sort, 'gateway'),
				skip: window.skip,
				take: window.take,
			}),
			this.db.gatewayConfig.count(),
		])

		return this.pagination.build(
			rows.map(row => ({ gateway: row.gateway, enabled: row.enabled, weight: row.weight })),
			total,
			window,
		)
	}
}
