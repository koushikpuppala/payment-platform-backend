import { randomUUID } from 'node:crypto'
import { DatabaseService } from '../src/database/database.service.js'
import { createApp } from './app.js'
import { resetDatabase } from './resetDatabase.js'

// The database itself refuses the mistakes that matter in installation completion, so a bug in a service shows up as
// a database error. One test per rule, with the exact constraint name.
describe('Installation job schema rules (e2e)', () => {
	let app: Awaited<ReturnType<typeof createApp>>
	let db: DatabaseService
	let branchId: string
	let customerId: string
	let engineerId: string
	let serviceId: string

	const failsWith = async (constraint: string, action: () => Promise<unknown>) => {
		const error = await action().then(
			() => null,
			(caught: unknown) => caught,
		)

		expect(error, 'the database accepted a row it should have rejected').not.toBeNull()
		expect(String((error as Error).message) + JSON.stringify(error)).toContain(constraint)
	}
	const job = (data: Record<string, unknown> = {}) =>
		db.installationJob.create({
			data: { serviceReferenceId: serviceId, customerId, branchId, ...data } as never,
		})
	const submission = (jobId: string, data: Record<string, unknown> = {}) =>
		db.jobSubmission.create({
			data: {
				jobId,
				clientSubmissionId: randomUUID(),
				engineerId,
				baseVersion: 1,
				completedOnDeviceAt: new Date(),
				outcome: 'REJECTED',
				...data,
			} as never,
		})

	beforeAll(async () => {
		app = await createApp({ probe: false })
		db = app.get(DatabaseService)
	})

	afterAll(async () => {
		await app.close()
	})

	beforeEach(async () => {
		await resetDatabase(db)

		const role = await db.role.findUniqueOrThrow({ where: { name: 'staff' } })
		const customerRole = await db.role.findUniqueOrThrow({ where: { name: 'customer' } })
		const staff = await db.user.create({
			data: { email: 'eng@example.test', passwordHash: 'x', roleId: role.id },
		})
		const owner = await db.user.create({
			data: {
				email: 'cust@example.test',
				passwordHash: 'x',
				roleId: customerRole.id,
				customer: { create: { name: 'Asha' } },
			},
			include: { customer: true },
		})

		engineerId = staff.id
		customerId = owner.customer?.id as string
		branchId = (await db.branch.create({ data: { code: 'MAIN', name: 'Main' } })).id
		serviceId = (
			await db.serviceReference.create({ data: { customerId, code: 'F1', label: 'Fibre' } })
		).id
	})

	it('rejects a job whose service belongs to another customer (composite key)', async () => {
		const stranger = await db.user.create({
			data: {
				email: 'other@example.test',
				passwordHash: 'x',
				roleId: (await db.role.findUniqueOrThrow({ where: { name: 'customer' } })).id,
				customer: { create: { name: 'Other' } },
			},
			include: { customer: true },
		})

		await failsWith('installation_jobs_service_reference_id_customer_id_fkey', () =>
			job({ customerId: stranger.customer?.id }),
		)
	})

	it('allows one job in flight per service, and a new one once it is completed or cancelled', async () => {
		const first = await job()

		await failsWith('installation_job_service_reference_id_open_unique', () => job())
		await db.installationJob.update({
			where: { id: first.id },
			data: { status: 'CANCELLED', cancelledAt: new Date(), cancelReason: 'moved' },
		})
		await expect(job()).resolves.toBeTruthy()
	})

	it('rejects version 0', async () => {
		await failsWith('installation_jobs_version_positive', () => job({ version: 0 }))
	})

	it('rejects a completed job without a time', async () => {
		await failsWith('installation_jobs_completed_has_time', () => job({ status: 'COMPLETED' }))
	})

	it('rejects a cancelled job without a time or a reason', async () => {
		await failsWith('installation_jobs_cancelled_has_reason', () =>
			job({ status: 'CANCELLED', cancelledAt: new Date() }),
		)
		await failsWith('installation_jobs_cancelled_has_reason', () =>
			job({ status: 'CANCELLED', cancelReason: 'x' }),
		)
	})

	it('rejects an assigned job without an engineer', async () => {
		await failsWith('installation_jobs_assigned_has_engineer', () => job({ status: 'ASSIGNED' }))
	})

	it('stores a client submission id once', async () => {
		const row = await job()
		const id = randomUUID()

		await submission(row.id, { clientSubmissionId: id })
		await failsWith('job_submission_client_submission_id_unique', () =>
			submission(row.id, { clientSubmissionId: id }),
		)
	})

	it('allows only one accepted submission per job', async () => {
		const row = await job()

		await submission(row.id, { outcome: 'ACCEPTED' })
		await failsWith('job_submission_job_id_accepted_unique', () =>
			submission(row.id, { outcome: 'ACCEPTED' }),
		)
		await expect(
			submission(row.id, { outcome: 'NEEDS_REVIEW', conflictReason: 'x' }),
		).resolves.toBeTruthy()
	})

	it('rejects base version 0, a held submission without a reason, and half a resolution', async () => {
		const row = await job()

		await failsWith('job_submissions_base_version_positive', () =>
			submission(row.id, { baseVersion: 0 }),
		)
		await failsWith('job_submissions_review_has_reason', () =>
			submission(row.id, { outcome: 'NEEDS_REVIEW' }),
		)
		await failsWith('job_submissions_resolved_together', () =>
			submission(row.id, { resolvedBy: engineerId }),
		)
	})

	describe('materials and evidence', () => {
		const material = (submissionId: string, data: Record<string, unknown>) =>
			db.jobMaterial.create({
				data: { submissionId, kind: 'DEVICE', sku: 'ONT-1', ...data } as never,
			})

		it('installs a device serial number at one place only, but lets held submissions carry it', async () => {
			const row = await job()
			const one = await submission(row.id)
			const two = await submission(row.id)
			const three = await submission(row.id)

			await material(one.id, { serialNumber: 'SN-1', installed: true })
			await failsWith('job_material_installed_serial_unique', () =>
				material(two.id, { serialNumber: 'SN-1', installed: true }),
			)
			await expect(
				material(three.id, { serialNumber: 'SN-1', installed: false }),
			).resolves.toBeTruthy()
		})

		it('rejects a device without a serial or with a quantity other than 1, and quantity 0', async () => {
			const row = await job()
			const one = await submission(row.id)

			await failsWith('job_materials_device_has_serial', () => material(one.id, {}))
			await failsWith('job_materials_device_has_serial', () =>
				material(one.id, { serialNumber: 'SN-2', quantity: 2 }),
			)
			await failsWith('job_materials_quantity_positive', () =>
				material(one.id, { kind: 'MATERIAL', quantity: 0 }),
			)
		})

		it('rejects an evidence hash that is not 64 lowercase hex, and a file stored twice', async () => {
			const row = await job()
			const one = await submission(row.id)
			const evidence = (sha256: string) =>
				db.jobEvidence.create({
					data: { submissionId: one.id, kind: 'PHOTO', storageKey: `jobs/${row.id}/a.jpg`, sha256 },
				})

			await failsWith('job_evidence_sha256_hex', () => evidence('A'.repeat(64)))
			await failsWith('job_evidence_sha256_hex', () => evidence('a'.repeat(10)))
			await evidence('a'.repeat(64))
			await failsWith('job_evidence_submission_id_storage_key_unique', () =>
				evidence('b'.repeat(64)),
			)
		})
	})
})
