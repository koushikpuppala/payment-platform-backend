import { Injectable } from '@nestjs/common'
import { AppException } from '../../common/errors/appException.js'
import { PaginationService } from '../../common/service/pagination.service.js'
import { toOrderBy } from '../../common/utils/sort.js'
import { DatabaseService } from '../../database/database.service.js'
import { isUniqueViolation } from '../../database/databaseErrors.js'
import type { Prisma } from '../../generated/prisma/client.js'
import type { Paginated } from '../../types/api.js'
import { AuditLogService } from '../auditLog/auditLog.service.js'
import { toBranchDto } from './branch.mapper.js'
import type { BranchDto, CreateBranchDto, UpdateBranchDto } from './dto/branch.dto.js'
import type { QueryBranchDto } from './dto/queryBranch.dto.js'

/**
 * Branches (spec 0006 child 0005, AC-4). A branch code is unique and never changes. Deactivating a branch stops new
 * staff assignments to it and leaves existing assignments and records visible. Each change is one audit row, written
 * in the same transaction.
 */
@Injectable()
export class BranchService {
	constructor(
		private readonly db: DatabaseService,
		private readonly audit: AuditLogService,
		private readonly pagination: PaginationService,
	) {}

	async create(dto: CreateBranchDto): Promise<BranchDto> {
		try {
			const row = await this.audit.recordChange(
				tx => tx.branch.create({ data: { code: dto.code, name: dto.name } }),
				created => ({
					action: 'CREATE',
					entity: 'branch',
					entityId: created.id,
					newData: { code: created.code, name: created.name, active: created.active },
				}),
			)

			return toBranchDto(row)
		} catch (error) {
			if (isUniqueViolation(error))
				throw new AppException('CONFLICT', 'A branch with this code already exists.')

			throw error
		}
	}

	async list(query: QueryBranchDto): Promise<Paginated<BranchDto>> {
		const window = this.pagination.resolve(query)
		const where: Prisma.BranchWhereInput =
			query.active === undefined ? {} : { active: query.active }
		const [rows, total] = await this.db.$transaction([
			this.db.branch.findMany({
				where,
				orderBy: toOrderBy(query.sort, 'code'),
				skip: window.skip,
				take: window.take,
			}),
			this.db.branch.count({ where }),
		])

		return this.pagination.build(rows.map(toBranchDto), total, window)
	}

	async update(id: string, dto: UpdateBranchDto): Promise<BranchDto> {
		const row = await this.audit.recordChange(
			async tx => {
				const before = await tx.branch.findUnique({ where: { id } })

				if (!before) throw new AppException('BRANCH_NOT_FOUND', 'Branch not found.')

				const after = await tx.branch.update({
					where: { id },
					data: { name: dto.name, active: dto.active },
				})

				return { before, after }
			},
			({ before, after }) => ({
				action: 'UPDATE',
				entity: 'branch',
				entityId: after.id,
				oldData: { name: before.name, active: before.active },
				newData: { name: after.name, active: after.active },
			}),
		)

		return toBranchDto(row.after)
	}
}
