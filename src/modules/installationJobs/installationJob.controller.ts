import {
	Body,
	Controller,
	Get,
	Param,
	ParseUUIDPipe,
	Patch,
	Post,
	Query,
	Res,
} from '@nestjs/common'
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger'
import type { Response } from 'express'
import { CurrentAuth } from '../../common/decorators/currentAuth.decorator.js'
import { Message } from '../../common/decorators/message.decorator.js'
import { RequirePermission } from '../../common/decorators/requirePermission.decorator.js'
import {
	ApiEnvelope,
	ApiPaginatedEnvelope,
} from '../../common/openapi/decorators/apiEnvelope.decorator.js'
import { ApiStandardErrors } from '../../common/openapi/decorators/apiStandardErrors.decorator.js'
import type { AuthContext } from '../../types/auth.js'
import {
	AssignInstallationJobDto,
	CancelInstallationJobDto,
	CreateInstallationJobDto,
	InstallationJobDto,
	QueryInstallationJobDto,
	UpdateInstallationJobDto,
} from './dto/installationJob.dto.js'
import {
	CreateJobSubmissionDto,
	JobSubmissionDto,
	JobSubmissionResultDto,
	QueryJobSubmissionDto,
	ResolveJobSubmissionDto,
} from './dto/jobSubmission.dto.js'
import { InstallationJobService } from './installationJob.service.js'
import { JobSubmissionService } from './jobSubmission.service.js'

const VERSION_NOTE =
	' Send the `version` you last saw. A stale version answers 409 `VERSION_CONFLICT`, a job that is no longer open answers 409 `JOB_NOT_OPEN`.'

/**
 * Installation jobs (Option B): the office manages them (`jobs.manage`), engineers read their branch's jobs
 * (`jobs.read`) and complete them (`jobs.complete`). A job outside the caller's branches answers 404.
 */
@Controller('installation-jobs')
@ApiTags('Installation jobs')
export class InstallationJobController {
	constructor(
		private readonly jobs: InstallationJobService,
		private readonly submissions: JobSubmissionService,
	) {}

	@Post()
	@RequirePermission('jobs.manage')
	@Message('Installation job created successfully.')
	@ApiOperation({
		summary: 'Create an installation job for a service',
		description:
			'One job in flight (`PENDING` or `ASSIGNED`) per service reference: a second one answers 409 `JOB_NOT_OPEN`. Staff may use only their own branches.',
	})
	@ApiEnvelope(InstallationJobDto, 201)
	@ApiStandardErrors()
	create(@CurrentAuth() auth: AuthContext, @Body() dto: CreateInstallationJobDto) {
		return this.jobs.create(auth, dto)
	}

	@Get()
	@RequirePermission('jobs.read')
	@Message('Installation jobs fetched successfully.')
	@ApiOperation({
		summary: 'List installation jobs',
		description:
			"The jobs of the caller's branches. `needsReview=true` lists the jobs that have a held submission waiting for an office decision.",
	})
	@ApiPaginatedEnvelope(InstallationJobDto)
	@ApiStandardErrors()
	list(@CurrentAuth() auth: AuthContext, @Query() query: QueryInstallationJobDto) {
		return this.jobs.list(auth, query)
	}

	@Get(':id')
	@RequirePermission('jobs.read')
	@Message('Installation job fetched successfully.')
	@ApiOperation({
		summary: 'Get one installation job',
		description: 'The app keeps its `version` as `baseVersion` for the completion.',
	})
	@ApiEnvelope(InstallationJobDto)
	@ApiStandardErrors()
	get(@CurrentAuth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
		return this.jobs.get(auth, id)
	}

	@Post(':id/assign')
	@RequirePermission('jobs.manage')
	@Message('Installation job assigned successfully.')
	@ApiOperation({
		summary: 'Assign a job to an engineer',
		description: `The engineer is an active staff user of the job's branch.${VERSION_NOTE}`,
	})
	@ApiEnvelope(InstallationJobDto, 201)
	@ApiStandardErrors()
	assign(
		@CurrentAuth() auth: AuthContext,
		@Param('id', ParseUUIDPipe) id: string,
		@Body() dto: AssignInstallationJobDto,
	) {
		return this.jobs.assign(auth, id, dto)
	}

	@Patch(':id')
	@RequirePermission('jobs.manage')
	@Message('Installation job updated successfully.')
	@ApiOperation({
		summary: 'Change the schedule or notes of a job',
		description: `Bumps the version.${VERSION_NOTE}`,
	})
	@ApiEnvelope(InstallationJobDto)
	@ApiStandardErrors()
	update(
		@CurrentAuth() auth: AuthContext,
		@Param('id', ParseUUIDPipe) id: string,
		@Body() dto: UpdateInstallationJobDto,
	) {
		return this.jobs.update(auth, id, dto)
	}

	@Post(':id/cancel')
	@RequirePermission('jobs.manage')
	@Message('Installation job cancelled successfully.')
	@ApiOperation({
		summary: 'Cancel a job',
		description: `Needs a reason. Bumps the version.${VERSION_NOTE}`,
	})
	@ApiEnvelope(InstallationJobDto, 201)
	@ApiStandardErrors()
	cancel(
		@CurrentAuth() auth: AuthContext,
		@Param('id', ParseUUIDPipe) id: string,
		@Body() dto: CancelInstallationJobDto,
	) {
		return this.jobs.cancel(auth, id, dto)
	}

	@Post(':id/submissions')
	@RequirePermission('jobs.complete')
	@Message('Submission recorded successfully.')
	@ApiOperation({
		summary: 'Complete a job (safe to repeat, safe to send late)',
		description:
			'A new accepted submission answers 201 and completes the job. The same `clientSubmissionId` again answers 200 with the stored answer and changes nothing. If the job was cancelled, reassigned or edited since `baseVersion`, answers 409 `JOB_CHANGED`; if another submission already completed it, 409 `JOB_ALREADY_COMPLETED`. In both cases the submission and its evidence are kept as `NEEDS_REVIEW` (repeat the call or read the job submissions to see it) and the job is untouched. A device serial number already installed elsewhere answers 409 `DEVICE_ALREADY_INSTALLED` and records nothing. An unknown evidence key or a duplicate answers 422. A job assigned to someone else answers 404.',
	})
	@ApiEnvelope(JobSubmissionResultDto, 201)
	@ApiResponse({
		status: 200,
		description: 'The stored answer of an earlier request with the same `clientSubmissionId`.',
	})
	@ApiStandardErrors()
	async submit(
		@CurrentAuth() auth: AuthContext,
		@Param('id', ParseUUIDPipe) id: string,
		@Body() dto: CreateJobSubmissionDto,
		@Res({ passthrough: true }) response: Response,
	) {
		const result = await this.submissions.submit(auth, id, dto)

		if (result.replayed) response.status(200)

		return result
	}

	@Get(':id/submissions')
	@RequirePermission('jobs.read')
	@Message('Submissions fetched successfully.')
	@ApiOperation({
		summary: 'List the submissions of a job',
		description: 'Newest first, with the devices, materials and evidence each one reports.',
	})
	@ApiPaginatedEnvelope(JobSubmissionDto)
	@ApiStandardErrors()
	listSubmissions(
		@CurrentAuth() auth: AuthContext,
		@Param('id', ParseUUIDPipe) id: string,
		@Query() query: QueryJobSubmissionDto,
	) {
		return this.submissions.listForJob(auth, id, query)
	}

	@Post(':id/submissions/:submissionId/resolve')
	@RequirePermission('jobs.manage')
	@Message('Submission resolved successfully.')
	@ApiOperation({
		summary: 'Accept or reject a held submission',
		description:
			'`accept` completes the job from the held submission and marks its devices installed, and is allowed only while the job is still open (409 `JOB_ALREADY_COMPLETED` or `JOB_NOT_OPEN` otherwise). `reject` closes it. A submission that is not held answers 409. Audited.',
	})
	@ApiEnvelope(JobSubmissionDto, 201)
	@ApiStandardErrors()
	resolve(
		@CurrentAuth() auth: AuthContext,
		@Param('id', ParseUUIDPipe) id: string,
		@Param('submissionId', ParseUUIDPipe) submissionId: string,
		@Body() dto: ResolveJobSubmissionDto,
	) {
		return this.submissions.resolve(auth, id, submissionId, dto)
	}
}
