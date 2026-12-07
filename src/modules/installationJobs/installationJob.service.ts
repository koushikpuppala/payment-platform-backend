import { Injectable } from '@nestjs/common'
import { AccessScopeService } from '../../common/auth/accessScope.service.js'
import { Clock } from '../../common/clock/clock.js'
import { AppException } from '../../common/errors/appException.js'
import { PaginationService } from '../../common/service/pagination.service.js'
import { toOrderBy } from '../../common/utils/sort.js'
import { DatabaseService } from '../../database/database.service.js'
import {
	AuditAction,
	type InstallationJob,
	JobStatus,
	type Prisma,
	SubmissionOutcome,
	UserStatus,
} from '../../generated/prisma/client.js'
import type { Paginated } from '../../types/api.js'
import type { AuditEntry } from '../../types/audit.js'
import type { AuthContext } from '../../types/auth.js'
import type { CodedError } from '../../types/gateway.js'
import { AuditLogService } from '../auditLog/auditLog.service.js'
import type {
	AssignInstallationJobDto,
	CancelInstallationJobDto,
	CreateInstallationJobDto,
	InstallationJobDto,
	QueryInstallationJobDto,
	UpdateInstallationJobDto,
} from './dto/installationJob.dto.js'

const ENTITY = 'installation_job'
const UNIQUE_VIOLATION = 'P2002'

export const toJobDto = (row: InstallationJob): InstallationJobDto => ({
	id: row.id,
	serviceReferenceId: row.serviceReferenceId,
	customerId: row.customerId,
	branchId: row.branchId,
	engineerId: row.engineerId,
	status: row.status,
	scheduledFor: row.scheduledFor?.toISOString() ?? null,
	notes: row.notes,
	version: row.version,
	completedAt: row.completedAt?.toISOString() ?? null,
	cancelledAt: row.cancelledAt?.toISOString() ?? null,
	cancelReason: row.cancelReason,
	createdAt: row.createdAt.toISOString(),
	updatedAt: row.updatedAt.toISOString(),
})

const isOpen = (status: JobStatus) => status === JobStatus.PENDING || status === JobStatus.ASSIGNED

const isUniqueViolation = (error: unknown) =>
	error instanceof Error && 'code' in error && (error as CodedError).code === UNIQUE_VIOLATION

/**
 * Installation jobs (Option B). The office creates a job for a customer's service reference, assigns it to an engineer
 * (a staff user of the same branch), edits it and cancels it. Every change takes the `version` the caller saw, runs
 * under a row lock and bumps the version, so two people changing a job at once never overwrite each other, and an
 * engineer's offline completion made against an older version is always noticed (see `JobSubmissionService`).
 * Staff reach only the jobs of their own branches; a job outside that scope answers 404.
 */
@Injectable()
export class InstallationJobService {
	constructor(
		private readonly db: DatabaseService,
		private readonly audit: AuditLogService,
		private readonly clock: Clock,
		private readonly scope: AccessScopeService,
		private readonly pagination: PaginationService,
	) {}

	async create(auth: AuthContext, dto: CreateInstallationJobDto): Promise<InstallationJobDto> {
		// A staff caller may use only a branch they belong to. An out of scope branch looks like a missing one.
		if (!(await this.scope.canUseBranch(auth, dto.branchId)))
			throw new AppException('BRANCH_NOT_FOUND', 'Branch not found.')

		const branch = await this.db.branch.findUnique({ where: { id: dto.branchId } })

		if (!branch) throw new AppException('BRANCH_NOT_FOUND', 'Branch not found.')

		if (!branch.active) throw new AppException('BRANCH_INACTIVE', 'This branch is not active.')

		const reference = await this.db.serviceReference.findUnique({
			where: { id: dto.serviceReferenceId },
		})

		if (!reference) throw new AppException('NOT_FOUND', 'Service not found.')

		const entries: AuditEntry[] = []
		const job = await this.db
			.$transaction(async tx => {
				const created = await tx.installationJob.create({
					data: {
						serviceReferenceId: reference.id,
						customerId: reference.customerId,
						branchId: branch.id,
						scheduledFor: dto.scheduledFor ? new Date(dto.scheduledFor) : null,
						notes: dto.notes ?? null,
					},
				})

				entries.push({
					action: AuditAction.CREATE,
					entity: ENTITY,
					entityId: created.id,
					newData: toJobDto(created),
				})
				await this.audit.recordInTransaction(tx, entries)

				return created
			})
			.catch((error: unknown) => {
				if (isUniqueViolation(error))
					throw new AppException(
						'JOB_NOT_OPEN',
						'This service already has an open installation job.',
					)

				throw error
			})

		this.audit.announce(entries)

		return toJobDto(job)
	}

	async list(
		auth: AuthContext,
		query: QueryInstallationJobDto,
	): Promise<Paginated<InstallationJobDto>> {
		const window = this.pagination.resolve(query)
		const where: Prisma.InstallationJobWhereInput = {
			AND: [await this.scope.jobWhere(auth)],
			...(query.status ? { status: query.status } : {}),
			...(query.engineerId ? { engineerId: query.engineerId } : {}),
			...(query.branchId ? { branchId: query.branchId } : {}),
			...(query.needsReview
				? { submissions: { some: { outcome: SubmissionOutcome.NEEDS_REVIEW } } }
				: {}),
		}
		const [rows, total] = await this.db.$transaction([
			this.db.installationJob.findMany({
				where,
				orderBy: toOrderBy(query.sort, 'scheduledFor'),
				skip: window.skip,
				take: window.take,
			}),
			this.db.installationJob.count({ where }),
		])

		return this.pagination.build(rows.map(toJobDto), total, window)
	}

	async get(auth: AuthContext, id: string): Promise<InstallationJobDto> {
		return toJobDto(await this.find(auth, id))
	}

	async assign(
		auth: AuthContext,
		id: string,
		dto: AssignInstallationJobDto,
	): Promise<InstallationJobDto> {
		const job = await this.find(auth, id)

		return this.change(job, dto.version, async tx => {
			const engineer = await tx.user.findFirst({
				where: {
					id: dto.engineerId,
					status: UserStatus.ACTIVE,
					role: { name: { in: ['staff', 'admin'] } },
					OR: [{ role: { name: 'admin' } }, { userBranches: { some: { branchId: job.branchId } } }],
				},
				select: { id: true },
			})

			if (!engineer) throw new AppException('NOT_FOUND', 'Engineer not found in this branch.')

			return { status: JobStatus.ASSIGNED, engineerId: engineer.id }
		})
	}

	async update(
		auth: AuthContext,
		id: string,
		dto: UpdateInstallationJobDto,
	): Promise<InstallationJobDto> {
		const job = await this.find(auth, id)

		return this.change(job, dto.version, async () => ({
			...(dto.scheduledFor ? { scheduledFor: new Date(dto.scheduledFor) } : {}),
			...(dto.notes !== undefined ? { notes: dto.notes } : {}),
		}))
	}

	async cancel(
		auth: AuthContext,
		id: string,
		dto: CancelInstallationJobDto,
	): Promise<InstallationJobDto> {
		const job = await this.find(auth, id)
		const now = this.clock.now()

		return this.change(job, dto.version, async () => ({
			status: JobStatus.CANCELLED,
			cancelledAt: now,
			cancelReason: dto.reason,
		}))
	}

	// One office change: lock the row, refuse a stale version or a job that is no longer open, apply, bump the version,
	// and write the audit row in the same transaction.
	private async change(
		seen: InstallationJob,
		version: number,
		build: (tx: Prisma.TransactionClient) => Promise<Prisma.InstallationJobUpdateInput>,
	): Promise<InstallationJobDto> {
		const entries: AuditEntry[] = []
		const job = await this.db.$transaction(async tx => {
			await tx.$queryRaw`SELECT id FROM installation_jobs WHERE id = ${seen.id}::uuid FOR NO KEY UPDATE`

			const current = await tx.installationJob.findUniqueOrThrow({ where: { id: seen.id } })

			if (current.version !== version)
				throw new AppException(
					'VERSION_CONFLICT',
					`The job changed since you loaded it. Its version is now ${current.version}.`,
				)

			if (!isOpen(current.status))
				throw new AppException(
					'JOB_NOT_OPEN',
					`The job is ${current.status} and can no longer change.`,
				)

			const updated = await tx.installationJob.update({
				where: { id: current.id },
				data: { ...(await build(tx)), version: { increment: 1 } },
			})

			entries.push({
				action: AuditAction.UPDATE,
				entity: ENTITY,
				entityId: current.id,
				oldData: toJobDto(current),
				newData: toJobDto(updated),
			})
			await this.audit.recordInTransaction(tx, entries)

			return updated
		})

		this.audit.announce(entries)

		return toJobDto(job)
	}

	/** A job the caller may see, or 404. */
	async find(auth: AuthContext, id: string): Promise<InstallationJob> {
		const job = await this.db.installationJob.findFirst({
			where: { id, ...(await this.scope.jobWhere(auth)) },
		})

		if (!job) throw new AppException('NOT_FOUND', 'Installation job not found.')

		return job
	}
}
