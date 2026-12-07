import { Injectable } from '@nestjs/common'
import { Clock } from '../../common/clock/clock.js'
import { AppException } from '../../common/errors/appException.js'
import { PaginationService } from '../../common/service/pagination.service.js'
import { DatabaseService } from '../../database/database.service.js'
import {
	AuditAction,
	JobStatus,
	type JobSubmission,
	MaterialKind,
	type Prisma,
	SubmissionOutcome,
} from '../../generated/prisma/client.js'
import type { Paginated } from '../../types/api.js'
import type { AuditEntry } from '../../types/audit.js'
import type { AuthContext } from '../../types/auth.js'
import type { CodedError } from '../../types/gateway.js'
import type {
	SubmissionDecided,
	SubmissionRow,
	SubmissionDecision,
	SubmissionHold,
} from '../../types/installationJob.js'
import { toOrderBy } from '../../common/utils/sort.js'
import { AuditLogService } from '../auditLog/auditLog.service.js'
import type {
	CreateJobSubmissionDto,
	JobSubmissionDto,
	JobSubmissionResultDto,
	QueryJobSubmissionDto,
	ResolveJobSubmissionDto,
} from './dto/jobSubmission.dto.js'
import { InstallationJobService } from './installationJob.service.js'

const ENTITY = 'job_submission'
const UNIQUE_VIOLATION = 'P2002'

const toDto = (row: SubmissionRow): JobSubmissionDto => ({
	id: row.id,
	jobId: row.jobId,
	clientSubmissionId: row.clientSubmissionId,
	engineerId: row.engineerId,
	baseVersion: row.baseVersion,
	outcome: row.outcome,
	conflictReason: row.conflictReason,
	completedOnDeviceAt: row.completedOnDeviceAt.toISOString(),
	receivedAt: row.receivedAt.toISOString(),
	resolvedBy: row.resolvedBy,
	resolvedAt: row.resolvedAt?.toISOString() ?? null,
	resolutionNote: row.resolutionNote,
	notes: row.notes,
	materials: row.materials.map(item => ({
		kind: item.kind,
		sku: item.sku,
		serialNumber: item.serialNumber,
		quantity: item.quantity,
		installed: item.installed,
	})),
	evidence: row.evidence.map(item => ({
		kind: item.kind,
		storageKey: item.storageKey,
		sha256: item.sha256,
	})),
})

const isUniqueViolation = (error: unknown) =>
	error instanceof Error && 'code' in error && (error as CodedError).code === UNIQUE_VIOLATION

/**
 * Completing an installation job, from the field app (Option B). A completion is never applied on top of a job the
 * office changed, and never lost, and sending it twice completes the job once:
 *
 * - The device makes `clientSubmissionId` once and reuses it on every retry, so a repeat finds the first answer.
 * - The job row is locked while the decision is made. The submission is accepted only when the job is open, assigned
 *   to the caller and still at the version the device loaded (`baseVersion`). Then the job completes and its
 *   version goes up.
 * - If the job was cancelled, reassigned or edited, or another submission already completed it, the submission and
 *   its evidence are kept as `needs_review` with the reason, the job is untouched, and the caller gets 409. An
 *   office user then accepts or rejects it (`resolve`), and that decision is audited.
 * - A device serial number can be installed at one place only (a partial unique index). A clash answers 409 and
 *   records nothing.
 */
@Injectable()
export class JobSubmissionService {
	constructor(
		private readonly db: DatabaseService,
		private readonly audit: AuditLogService,
		private readonly clock: Clock,
		private readonly jobs: InstallationJobService,
		private readonly pagination: PaginationService,
	) {}

	/** `replayed` tells the controller to answer 200 instead of 201. */
	async submit(
		auth: AuthContext,
		jobId: string,
		dto: CreateJobSubmissionDto,
	): Promise<JobSubmissionResultDto> {
		const prior = await this.db.jobSubmission.findUnique({
			where: { clientSubmissionId: dto.clientSubmissionId },
		})

		if (prior) return this.replay(auth, jobId, prior)

		await this.jobs.find(auth, jobId)
		this.checkPayload(jobId, dto)

		const entries: AuditEntry[] = []
		const outcome = await this.db
			.$transaction(tx => this.decide(tx, auth, jobId, dto, entries))
			.catch(async (error: unknown): Promise<SubmissionDecided> => {
				if (!isUniqueViolation(error)) throw error

				// Either the same clientSubmissionId won a race, or a device serial is installed elsewhere.
				const raced = await this.db.jobSubmission.findUnique({
					where: { clientSubmissionId: dto.clientSubmissionId },
				})

				if (raced) return { replay: raced }

				throw new AppException(
					'DEVICE_ALREADY_INSTALLED',
					'A device serial number in this submission is already installed elsewhere. Nothing was recorded.',
				)
			})

		if (outcome.replay) return this.replay(auth, jobId, outcome.replay)

		this.audit.announce(entries)

		if (outcome.held)
			throw new AppException(
				outcome.held.code,
				`${outcome.held.reason} The submission was kept for review (${outcome.submission.id}).`,
			)

		return {
			submissionId: outcome.submission.id,
			status: outcome.submission.outcome,
			jobStatus: JobStatus.COMPLETED.toLowerCase(),
			reason: null,
			replayed: false,
		}
	}

	async listForJob(
		auth: AuthContext,
		jobId: string,
		query: QueryJobSubmissionDto,
	): Promise<Paginated<JobSubmissionDto>> {
		await this.jobs.find(auth, jobId)

		const window = this.pagination.resolve(query)
		const [rows, total] = await this.db.$transaction([
			this.db.jobSubmission.findMany({
				where: { jobId },
				include: { materials: true, evidence: true },
				orderBy: toOrderBy(query.sort, '-receivedAt'),
				skip: window.skip,
				take: window.take,
			}),
			this.db.jobSubmission.count({ where: { jobId } }),
		])

		return this.pagination.build(rows.map(toDto), total, window)
	}

	async resolve(
		auth: AuthContext,
		jobId: string,
		submissionId: string,
		dto: ResolveJobSubmissionDto,
	): Promise<JobSubmissionDto> {
		await this.jobs.find(auth, jobId)

		const entries: AuditEntry[] = []
		const row = await this.db
			.$transaction(tx => this.settle(tx, auth, jobId, submissionId, dto, entries))
			.catch((error: unknown) => {
				if (isUniqueViolation(error))
					throw new AppException(
						'DEVICE_ALREADY_INSTALLED',
						'A device serial number in this submission is already installed elsewhere.',
					)

				throw error
			})

		this.audit.announce(entries)

		return toDto(row)
	}

	// The checks a bad payload fails before anything is stored.
	private checkPayload(jobId: string, dto: CreateJobSubmissionDto) {
		const serials = dto.devices.map(device => device.serialNumber)
		const keys = dto.evidence.map(item => item.storageKey)

		if (new Set(serials).size !== serials.length)
			throw new AppException('UNPROCESSABLE', 'A device serial number appears twice.')

		if (new Set(keys).size !== keys.length)
			throw new AppException('UNPROCESSABLE', 'An evidence file appears twice.')

		if (keys.some(key => !key.startsWith(`jobs/${jobId}/`)))
			throw new AppException('UNPROCESSABLE', `Every evidence key must start with jobs/${jobId}/.`)
	}

	// The stored answer of a request seen before. A clientSubmissionId that belongs to another job or engineer is a
	// mistake in the caller, not a replay.
	private async replay(
		auth: AuthContext,
		jobId: string,
		prior: JobSubmission,
	): Promise<JobSubmissionResultDto> {
		if (prior.jobId !== jobId || prior.engineerId !== auth.userId)
			throw new AppException(
				'IDEMPOTENCY_KEY_REUSED',
				'This clientSubmissionId was already used for a different submission.',
			)

		const job = await this.db.installationJob.findUniqueOrThrow({ where: { id: prior.jobId } })

		return {
			submissionId: prior.id,
			status: prior.outcome,
			jobStatus: job.status.toLowerCase(),
			reason: prior.conflictReason,
			replayed: true,
		}
	}

	// One transaction under the job row lock: decide, store the submission and what it reports, complete the job when
	// it is accepted, and audit.
	private async decide(
		tx: Prisma.TransactionClient,
		auth: AuthContext,
		jobId: string,
		dto: CreateJobSubmissionDto,
		entries: AuditEntry[],
	): Promise<SubmissionDecided> {
		entries.length = 0

		await tx.$queryRaw`SELECT id FROM installation_jobs WHERE id = ${jobId}::uuid FOR NO KEY UPDATE`

		// A concurrent request with the same id may have finished while we waited for the lock.
		const raced = await tx.jobSubmission.findUnique({
			where: { clientSubmissionId: dto.clientSubmissionId },
		})

		if (raced) return { replay: raced }

		const job = await tx.installationJob.findUniqueOrThrow({ where: { id: jobId } })
		const held = this.hold(job.status, job.version, job.engineerId, dto.baseVersion, auth.userId)
		const accepted = held === null
		const now = this.clock.now()

		const submission = await tx.jobSubmission.create({
			data: {
				jobId,
				clientSubmissionId: dto.clientSubmissionId,
				engineerId: auth.userId,
				baseVersion: dto.baseVersion,
				completedOnDeviceAt: new Date(dto.completedOnDeviceAt),
				outcome: accepted ? SubmissionOutcome.ACCEPTED : SubmissionOutcome.NEEDS_REVIEW,
				conflictReason: held?.reason ?? null,
				notes: dto.notes ?? null,
				materials: {
					create: [
						...dto.devices.map(device => ({
							kind: MaterialKind.DEVICE,
							sku: device.sku,
							serialNumber: device.serialNumber,
							quantity: 1,
							installed: accepted,
						})),
						...dto.materials.map(item => ({
							kind: MaterialKind.MATERIAL,
							sku: item.sku,
							quantity: item.quantity,
							installed: accepted,
						})),
					],
				},
				evidence: { create: dto.evidence },
			},
		})

		entries.push({
			action: AuditAction.CREATE,
			entity: ENTITY,
			entityId: submission.id,
			newData: {
				jobId,
				outcome: submission.outcome,
				baseVersion: dto.baseVersion,
				conflictReason: held?.reason ?? null,
			},
		})

		if (accepted) {
			const done = await tx.installationJob.update({
				where: { id: jobId },
				data: { status: JobStatus.COMPLETED, completedAt: now, version: { increment: 1 } },
			})

			entries.push({
				action: AuditAction.UPDATE,
				entity: 'installation_job',
				entityId: jobId,
				oldData: { status: job.status, version: job.version },
				newData: { status: done.status, version: done.version, submissionId: submission.id },
			})
		}

		await this.audit.recordInTransaction(tx, entries)

		return { submission, held }
	}

	// Why a submission cannot be applied, or null when it can. A job that is open, at the version the device loaded
	// but assigned to somebody else is not the caller's to complete: that is a 404, not a held submission.
	private hold(
		status: JobStatus,
		version: number,
		engineerId: string | null,
		baseVersion: number,
		callerId: string,
	): SubmissionHold | null {
		if (status === JobStatus.COMPLETED)
			return { code: 'JOB_ALREADY_COMPLETED', reason: 'The job was already completed.' }

		if (status === JobStatus.CANCELLED)
			return { code: 'JOB_CHANGED', reason: 'The job was cancelled.' }

		if (version !== baseVersion)
			return {
				code: 'JOB_CHANGED',
				reason: `The job changed (version ${baseVersion} became ${version}) after you loaded it.`,
			}

		if (engineerId !== callerId) throw new AppException('NOT_FOUND', 'Installation job not found.')

		return null
	}

	// An office decision on a held submission, under the job row lock, in one transaction.
	private async settle(
		tx: Prisma.TransactionClient,
		auth: AuthContext,
		jobId: string,
		submissionId: string,
		dto: ResolveJobSubmissionDto,
		entries: AuditEntry[],
	): Promise<SubmissionRow> {
		entries.length = 0

		await tx.$queryRaw`SELECT id FROM installation_jobs WHERE id = ${jobId}::uuid FOR NO KEY UPDATE`

		const held = await tx.jobSubmission.findFirst({ where: { id: submissionId, jobId } })

		if (!held) throw new AppException('NOT_FOUND', 'Submission not found.')

		if (held.outcome !== SubmissionOutcome.NEEDS_REVIEW)
			throw new AppException('CONFLICT', `This submission is already ${held.outcome}.`)

		const job = await tx.installationJob.findUniqueOrThrow({ where: { id: jobId } })
		const decision: SubmissionDecision = dto.decision
		const now = this.clock.now()

		if (decision === 'accept') {
			if (job.status === JobStatus.COMPLETED)
				throw new AppException('JOB_ALREADY_COMPLETED', 'The job was already completed.')

			if (job.status === JobStatus.CANCELLED)
				throw new AppException('JOB_NOT_OPEN', 'The job was cancelled and cannot be completed.')

			await tx.jobMaterial.updateMany({
				where: { submissionId },
				data: { installed: true },
			})

			const done = await tx.installationJob.update({
				where: { id: jobId },
				data: { status: JobStatus.COMPLETED, completedAt: now, version: { increment: 1 } },
			})

			entries.push({
				action: AuditAction.UPDATE,
				entity: 'installation_job',
				entityId: jobId,
				oldData: { status: job.status, version: job.version },
				newData: { status: done.status, version: done.version, submissionId },
			})
		}

		const settled = await tx.jobSubmission.update({
			where: { id: submissionId },
			data: {
				outcome: decision === 'accept' ? SubmissionOutcome.ACCEPTED : SubmissionOutcome.REJECTED,
				resolvedBy: auth.userId,
				resolvedAt: now,
				resolutionNote: dto.note,
			},
			include: { materials: true, evidence: true },
		})

		entries.push({
			action: AuditAction.UPDATE,
			entity: ENTITY,
			entityId: submissionId,
			oldData: { outcome: held.outcome },
			newData: { outcome: settled.outcome, resolvedBy: auth.userId, note: dto.note },
		})
		await this.audit.recordInTransaction(tx, entries)

		return settled
	}
}
