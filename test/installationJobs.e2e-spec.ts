import { randomUUID } from 'node:crypto'
import type { INestApplication } from '@nestjs/common'
import { DatabaseService } from '../src/database/database.service.js'
import { createApp } from './app.js'
import { useEnv } from './env.js'
import { createSession, type TestSession, withBearer } from './helpers/signIn.js'
import { resetDatabase } from './resetDatabase.js'

const HASH = 'a'.repeat(64)

describe('Installation jobs (e2e)', () => {
	const settings = useEnv()
	let app: INestApplication
	let db: DatabaseService
	let office: TestSession
	let ravi: TestSession
	let meera: TestSession
	let outsider: TestSession
	let admin: TestSession
	let customer: TestSession
	let branchId: string
	let otherBranchId: string
	let serviceId: string

	const as = (session: TestSession) => withBearer(app, session.accessToken)
	const createJob = (session = office, extra: Record<string, unknown> = {}) =>
		as(session)
			.post('/api/v1/installation-jobs')
			.send({ serviceReferenceId: serviceId, branchId, ...extra })
	const newJob = async () =>
		(await createJob().expect(201)).body.result as { id: string; version: number }
	const assign = (id: string, engineer: TestSession, version: number, session = office) =>
		as(session)
			.post(`/api/v1/installation-jobs/${id}/assign`)
			.send({ engineerId: engineer.userId, version })
	// A job assigned to ravi, at version 2.
	const assignedJob = async () => {
		const job = await newJob()

		await assign(job.id, ravi, job.version).expect(201)

		return { id: job.id, version: job.version + 1 }
	}
	const body = (jobId: string, baseVersion: number, extra: Record<string, unknown> = {}) => ({
		clientSubmissionId: randomUUID(),
		baseVersion,
		completedOnDeviceAt: '2026-12-07T08:00:00Z',
		devices: [{ sku: 'ONT-1', serialNumber: `SN-${randomUUID()}` }],
		materials: [{ sku: 'CABLE-CAT6', quantity: 30 }],
		evidence: [{ kind: 'PHOTO', storageKey: `jobs/${jobId}/a1.jpg`, sha256: HASH }],
		notes: 'Router in the living room',
		...extra,
	})
	const submit = (id: string, payload: object, session = ravi) =>
		as(session).post(`/api/v1/installation-jobs/${id}/submissions`).send(payload)
	const stored = (id: string) => db.installationJob.findUniqueOrThrow({ where: { id } })

	beforeAll(async () => {
		settings.set({})
		app = await createApp({ probe: false })
		db = app.get(DatabaseService)
	})

	afterAll(async () => {
		settings.restore()
		await app.close()
	})

	beforeEach(async () => {
		await resetDatabase(db)
		customer = await createSession(app, { role: 'customer', name: 'Asha' })
		office = await createSession(app, { role: 'staff' })
		ravi = await createSession(app, { role: 'staff' })
		meera = await createSession(app, { role: 'staff' })
		outsider = await createSession(app, { role: 'staff' })
		admin = await createSession(app, { role: 'admin' })

		const branch = await db.branch.create({ data: { code: 'MAIN', name: 'Main' } })
		const other = await db.branch.create({ data: { code: 'EAST', name: 'East' } })

		branchId = branch.id
		otherBranchId = other.id
		for (const user of [office, ravi, meera])
			await db.userBranch.create({ data: { userId: user.userId, branchId } })
		await db.userBranch.create({ data: { userId: outsider.userId, branchId: otherBranchId } })

		const person = await db.customer.findFirstOrThrow()

		serviceId = (
			await db.serviceReference.create({
				data: { customerId: person.id, code: 'FIBRE-1', label: 'Fibre, 12 Park Road' },
			})
		).id
	})

	describe('office changes', () => {
		it('creates a job in the branch, pending, version 1, audited', async () => {
			const response = await createJob(office, { notes: 'Call first' }).expect(201)

			expect(response.body.result).toMatchObject({
				status: 'PENDING',
				version: 1,
				branchId,
				engineerId: null,
				notes: 'Call first',
			})
			expect(
				await db.auditLog.count({ where: { entity: 'installation_job', action: 'CREATE' } }),
			).toBe(1)
		})

		it('allows one open job per service and a new one after the first is cancelled', async () => {
			const job = await newJob()

			await createJob()
				.expect(409)
				.expect(res => expect(res.body.code).toBe('JOB_NOT_OPEN'))
			await as(office)
				.post(`/api/v1/installation-jobs/${job.id}/cancel`)
				.send({ version: job.version, reason: 'Customer moved' })
				.expect(201)
			await createJob().expect(201)
		})

		it('refuses a branch the staff user does not belong to, and an unknown service', async () => {
			await createJob(office, { branchId: otherBranchId }).expect(404)
			await as(office)
				.post('/api/v1/installation-jobs')
				.send({ serviceReferenceId: randomUUID(), branchId })
				.expect(404)
			await createJob(admin, { branchId: otherBranchId }).expect(201)
		})

		it('assigns an active staff user of the branch and bumps the version', async () => {
			const job = await newJob()
			const response = await assign(job.id, ravi, 1).expect(201)

			expect(response.body.result).toMatchObject({
				status: 'ASSIGNED',
				engineerId: ravi.userId,
				version: 2,
			})
			await assign(job.id, outsider, 2).expect(404)
			await assign(job.id, customer, 2).expect(404)
		})

		it('answers VERSION_CONFLICT for a stale version and changes nothing', async () => {
			const job = await newJob()

			await assign(job.id, ravi, 1).expect(201)

			const stale = await as(office)
				.patch(`/api/v1/installation-jobs/${job.id}`)
				.send({ version: 1, notes: 'late edit' })
				.expect(409)

			expect(stale.body.code).toBe('VERSION_CONFLICT')
			expect((await stored(job.id)).notes).toBeNull()
		})

		it('refuses changes to a job that is no longer open', async () => {
			const job = await newJob()

			await as(office)
				.post(`/api/v1/installation-jobs/${job.id}/cancel`)
				.send({ version: 1, reason: 'No longer needed' })
				.expect(201)
			await as(office)
				.patch(`/api/v1/installation-jobs/${job.id}`)
				.send({ version: 2, notes: 'x' })
				.expect(409)
				.expect(res => expect(res.body.code).toBe('JOB_NOT_OPEN'))
			await as(office)
				.post(`/api/v1/installation-jobs/${job.id}/cancel`)
				.send({ version: 1, reason: 'twice' })
				.expect(409)
		})

		it('two office changes with the same version: one wins, one gets VERSION_CONFLICT', async () => {
			const job = await newJob()
			const [a, b] = await Promise.all([
				as(office).patch(`/api/v1/installation-jobs/${job.id}`).send({ version: 1, notes: 'A' }),
				as(office).patch(`/api/v1/installation-jobs/${job.id}`).send({ version: 1, notes: 'B' }),
			])

			expect([a.status, b.status].sort()).toEqual([200, 409])
			expect((await stored(job.id)).version).toBe(2)
		})
	})

	describe('visibility', () => {
		it("lists and gets only the jobs of the caller's branches", async () => {
			const job = await newJob()
			const mine = await as(ravi).get('/api/v1/installation-jobs').expect(200)
			const theirs = await as(outsider).get('/api/v1/installation-jobs').expect(200)

			expect(mine.body.result.map((row: { id: string }) => row.id)).toEqual([job.id])
			expect(theirs.body.result).toEqual([])
			await as(outsider).get(`/api/v1/installation-jobs/${job.id}`).expect(404)
			await as(admin).get(`/api/v1/installation-jobs/${job.id}`).expect(200)
		})

		it('keeps customers out and answers 400 for a bad id', async () => {
			const job = await newJob()

			await as(customer).get('/api/v1/installation-jobs').expect(403)
			await as(customer).get(`/api/v1/installation-jobs/${job.id}`).expect(403)
			await as(office).get('/api/v1/installation-jobs/not-a-uuid').expect(400)
		})
	})

	describe('completing a job', () => {
		it('accepts a completion at the loaded version: job completed, devices installed, evidence stored, audited', async () => {
			const job = await assignedJob()
			const payload = body(job.id, job.version)
			const response = await submit(job.id, payload).expect(201)

			expect(response.body.result).toMatchObject({
				status: 'ACCEPTED',
				jobStatus: 'completed',
				reason: null,
				replayed: false,
			})

			const done = await stored(job.id)

			expect(done).toMatchObject({ status: 'COMPLETED', version: job.version + 1 })
			expect(done.completedAt).not.toBeNull()
			expect(await db.jobMaterial.count({ where: { installed: true } })).toBe(2)
			expect(await db.jobEvidence.count()).toBe(1)
			expect(await db.auditLog.count({ where: { entity: 'job_submission' } })).toBe(1)
		})

		it('answers the same clientSubmissionId again with 200 and the stored answer, changing nothing', async () => {
			const job = await assignedJob()
			const payload = body(job.id, job.version)

			await submit(job.id, payload).expect(201)

			const again = await submit(job.id, payload).expect(200)

			expect(again.body.result).toMatchObject({ status: 'ACCEPTED', replayed: true })
			expect(await db.jobSubmission.count()).toBe(1)
			expect((await stored(job.id)).version).toBe(job.version + 1)
		})

		it('two identical submissions at once complete the job once', async () => {
			const job = await assignedJob()
			const payload = body(job.id, job.version)
			const [a, b] = await Promise.all([submit(job.id, payload), submit(job.id, payload)])

			expect([a.status, b.status].sort()).toEqual([200, 201])
			expect(await db.jobSubmission.count()).toBe(1)
			expect(await db.jobSubmission.count({ where: { outcome: 'ACCEPTED' } })).toBe(1)
		})

		it('holds the submission when the office changed the job: 409 JOB_CHANGED, job untouched, work kept', async () => {
			const job = await assignedJob()

			// The engineer loaded version 2, then the office rescheduled (version 3).
			await as(office)
				.patch(`/api/v1/installation-jobs/${job.id}`)
				.send({ version: job.version, scheduledFor: '2026-12-09T09:00:00Z' })
				.expect(200)

			const payload = body(job.id, job.version)
			const response = await submit(job.id, payload).expect(409)

			expect(response.body.code).toBe('JOB_CHANGED')
			expect(await stored(job.id)).toMatchObject({ status: 'ASSIGNED', version: job.version + 1 })

			const held = await db.jobSubmission.findFirstOrThrow()

			expect(held).toMatchObject({ outcome: 'NEEDS_REVIEW', baseVersion: job.version })
			expect(held.conflictReason).toContain('changed')
			expect(await db.jobEvidence.count()).toBe(1)
			expect(await db.jobMaterial.count({ where: { installed: true } })).toBe(0)

			// Repeating it answers 200 with the held state, so the device learns what happened.
			const again = await submit(job.id, payload).expect(200)

			expect(again.body.result).toMatchObject({
				status: 'NEEDS_REVIEW',
				submissionId: held.id,
				replayed: true,
			})
			expect(
				(await as(office).get('/api/v1/installation-jobs?needsReview=true').expect(200)).body
					.result,
			).toHaveLength(1)
		})

		it('holds a submission for a cancelled job', async () => {
			const job = await assignedJob()

			await as(office)
				.post(`/api/v1/installation-jobs/${job.id}/cancel`)
				.send({ version: job.version, reason: 'Customer cancelled' })
				.expect(201)

			const response = await submit(job.id, body(job.id, job.version)).expect(409)

			expect(response.body.code).toBe('JOB_CHANGED')
			expect((await stored(job.id)).status).toBe('CANCELLED')
		})

		it('holds a submission from an engineer the job was reassigned away from', async () => {
			const job = await assignedJob()

			await assign(job.id, meera, job.version).expect(201)

			const response = await submit(job.id, body(job.id, job.version)).expect(409)

			expect(response.body.code).toBe('JOB_CHANGED')
			expect((await stored(job.id)).engineerId).toBe(meera.userId)
		})

		it('holds a second completion of an already completed job: 409 JOB_ALREADY_COMPLETED', async () => {
			const job = await assignedJob()

			await submit(job.id, body(job.id, job.version)).expect(201)

			const late = await submit(job.id, body(job.id, job.version)).expect(409)

			expect(late.body.code).toBe('JOB_ALREADY_COMPLETED')
			expect(await db.jobSubmission.count({ where: { outcome: 'ACCEPTED' } })).toBe(1)
			expect(await db.jobSubmission.count({ where: { outcome: 'NEEDS_REVIEW' } })).toBe(1)
		})

		it('answers 404 to an engineer who is not assigned at the current version, and to another branch', async () => {
			const job = await assignedJob()

			await submit(job.id, body(job.id, job.version), meera).expect(404)
			await submit(job.id, body(job.id, job.version), outsider).expect(404)
			expect(await db.jobSubmission.count()).toBe(0)
		})

		it('refuses a device serial number already installed elsewhere and records nothing', async () => {
			const first = await assignedJob()

			await submit(
				first.id,
				body(first.id, first.version, { devices: [{ sku: 'ONT-1', serialNumber: 'SN-SHARED' }] }),
			).expect(201)

			// A second service and job in the same branch.
			const person = await db.customer.findFirstOrThrow()
			const second = await db.serviceReference.create({
				data: { customerId: person.id, code: 'FIBRE-2', label: 'Fibre, 14 Park Road' },
			})
			const job = (
				await as(office)
					.post('/api/v1/installation-jobs')
					.send({ serviceReferenceId: second.id, branchId })
					.expect(201)
			).body.result

			await assign(job.id, ravi, 1).expect(201)

			const clash = await submit(
				job.id,
				body(job.id, 2, { devices: [{ sku: 'ONT-1', serialNumber: 'SN-SHARED' }] }),
			).expect(409)

			expect(clash.body.code).toBe('DEVICE_ALREADY_INSTALLED')
			expect(await db.jobSubmission.count()).toBe(1)
			expect((await stored(job.id)).status).toBe('ASSIGNED')
		})

		it('refuses a payload with an evidence key of another job, a repeated serial or a repeated file', async () => {
			const job = await assignedJob()
			const bad = [
				body(job.id, job.version, {
					evidence: [{ kind: 'PHOTO', storageKey: 'jobs/other/a.jpg', sha256: HASH }],
				}),
				body(job.id, job.version, {
					devices: [
						{ sku: 'A', serialNumber: 'S1' },
						{ sku: 'B', serialNumber: 'S1' },
					],
				}),
				body(job.id, job.version, {
					evidence: [
						{ kind: 'PHOTO', storageKey: `jobs/${job.id}/a.jpg`, sha256: HASH },
						{ kind: 'PHOTO', storageKey: `jobs/${job.id}/a.jpg`, sha256: HASH },
					],
				}),
			]

			for (const payload of bad) await submit(job.id, payload).expect(422)
			expect(await db.jobSubmission.count()).toBe(0)
		})

		it('validates the body: bad hash, bad kind, bad quantity, missing id', async () => {
			const job = await assignedJob()

			await submit(
				job.id,
				body(job.id, job.version, {
					evidence: [{ kind: 'PHOTO', storageKey: `jobs/${job.id}/a.jpg`, sha256: 'xyz' }],
				}),
			).expect(400)
			await submit(
				job.id,
				body(job.id, job.version, {
					evidence: [{ kind: 'video', storageKey: `jobs/${job.id}/a.mp4`, sha256: HASH }],
				}),
			).expect(400)
			await submit(
				job.id,
				body(job.id, job.version, { materials: [{ sku: 'C', quantity: 0 }] }),
			).expect(400)
			await submit(job.id, { ...body(job.id, job.version), clientSubmissionId: 'nope' }).expect(400)
		})

		it('refuses a clientSubmissionId already used for another job', async () => {
			const job = await assignedJob()
			const payload = body(job.id, job.version)

			await submit(job.id, payload).expect(201)

			const person = await db.customer.findFirstOrThrow()
			const second = await db.serviceReference.create({
				data: { customerId: person.id, code: 'FIBRE-3', label: 'Fibre, 16 Park Road' },
			})
			const other = (
				await as(office)
					.post('/api/v1/installation-jobs')
					.send({ serviceReferenceId: second.id, branchId })
					.expect(201)
			).body.result

			await assign(other.id, ravi, 1).expect(201)
			await submit(other.id, {
				...body(other.id, 2),
				clientSubmissionId: payload.clientSubmissionId,
			})
				.expect(422)
				.expect(res => expect(res.body.code).toBe('IDEMPOTENCY_KEY_REUSED'))
		})
	})

	describe('resolving a held submission', () => {
		const holdOne = async () => {
			const job = await assignedJob()

			await as(office)
				.patch(`/api/v1/installation-jobs/${job.id}`)
				.send({ version: job.version, notes: 'changed' })
				.expect(200)
			await submit(job.id, body(job.id, job.version)).expect(409)

			const held = await db.jobSubmission.findFirstOrThrow()

			return { job, held }
		}
		const resolve = (jobId: string, id: string, decision: string, session = office) =>
			as(session)
				.post(`/api/v1/installation-jobs/${jobId}/submissions/${id}/resolve`)
				.send({ decision, note: 'Checked with the engineer' })

		it('accept completes the job, marks devices installed and is audited with who decided', async () => {
			const { job, held } = await holdOne()
			const response = await resolve(job.id, held.id, 'accept').expect(201)

			expect(response.body.result).toMatchObject({
				outcome: 'ACCEPTED',
				resolvedBy: office.userId,
				resolutionNote: 'Checked with the engineer',
			})
			expect(await stored(job.id)).toMatchObject({ status: 'COMPLETED' })
			expect(await db.jobMaterial.count({ where: { installed: true } })).toBe(2)
			expect(
				await db.auditLog.count({ where: { entity: 'job_submission', action: 'UPDATE' } }),
			).toBe(1)
		})

		it('reject closes the held submission and leaves the job open', async () => {
			const { job, held } = await holdOne()

			await resolve(job.id, held.id, 'reject').expect(201)
			expect(await stored(job.id)).toMatchObject({ status: 'ASSIGNED' })
			expect(await db.jobSubmission.findUniqueOrThrow({ where: { id: held.id } })).toMatchObject({
				outcome: 'REJECTED',
			})
			expect(await db.jobMaterial.count({ where: { installed: true } })).toBe(0)
		})

		it('cannot be resolved twice, and accept is refused once the job is completed or cancelled', async () => {
			const { job, held } = await holdOne()

			await resolve(job.id, held.id, 'reject').expect(201)
			await resolve(job.id, held.id, 'accept').expect(409)

			const second = await submit(job.id, body(job.id, job.version + 1)).expect(201)

			expect(second.body.result.status).toBe('ACCEPTED')

			const third = await submit(job.id, body(job.id, job.version + 1)).expect(409)

			expect(third.body.code).toBe('JOB_ALREADY_COMPLETED')

			const late = await db.jobSubmission.findFirstOrThrow({ where: { outcome: 'NEEDS_REVIEW' } })

			await resolve(job.id, late.id, 'accept')
				.expect(409)
				.expect(res => expect(res.body.code).toBe('JOB_ALREADY_COMPLETED'))
		})

		it('accept is refused when a device serial was installed elsewhere in the meantime', async () => {
			const { job, held } = await holdOne()
			const serial = (
				await db.jobMaterial.findFirstOrThrow({ where: { submissionId: held.id, kind: 'DEVICE' } })
			).serialNumber as string
			const other = await db.jobSubmission.create({
				data: {
					jobId: job.id,
					clientSubmissionId: randomUUID(),
					engineerId: ravi.userId,
					baseVersion: 1,
					completedOnDeviceAt: new Date(),
					outcome: 'REJECTED',
					materials: {
						create: [
							{ kind: 'DEVICE', sku: 'ONT-1', serialNumber: serial, quantity: 1, installed: true },
						],
					},
				},
			})

			expect(other.id).toBeTruthy()
			await resolve(job.id, held.id, 'accept')
				.expect(409)
				.expect(res => expect(res.body.code).toBe('DEVICE_ALREADY_INSTALLED'))
			expect(await stored(job.id)).toMatchObject({ status: 'ASSIGNED' })
		})

		it("is limited to the caller's branch, and validates the decision", async () => {
			const { job, held } = await holdOne()

			await resolve(job.id, held.id, 'accept', outsider).expect(404)
			await resolve(job.id, held.id, 'maybe').expect(400)
			await resolve(job.id, randomUUID(), 'accept').expect(404)
		})

		it('lists the submissions of a job with what they report', async () => {
			const { job, held } = await holdOne()
			const response = await as(office)
				.get(`/api/v1/installation-jobs/${job.id}/submissions`)
				.expect(200)

			expect(response.body.result).toHaveLength(1)
			expect(response.body.result[0]).toMatchObject({
				id: held.id,
				outcome: 'NEEDS_REVIEW',
				materials: expect.arrayContaining([expect.objectContaining({ sku: 'CABLE-CAT6' })]),
				evidence: [expect.objectContaining({ kind: 'PHOTO' })],
			})
			await as(outsider).get(`/api/v1/installation-jobs/${job.id}/submissions`).expect(404)
		})
	})
})
