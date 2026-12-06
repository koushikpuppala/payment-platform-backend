import { DatabaseService } from '../src/database/database.service.js'
import { createApp } from './app.js'
import { resetDatabase } from './resetDatabase.js'
import { ProbeService } from './probe/probe.service.js'
import { useEnv } from './env.js'
import { createSession, withBearer } from './helpers/signIn.js'

type AuditRow = {
	action: string
	entity: string
	entityId: string
	actor: string | null
	requestId: string | null
	oldData: { title: string } | null
	newData: { title: string } | null
}

const startApp = async (env: Record<string, string | undefined>) => {
	const settings = useEnv()

	settings.set(env)

	const app = await createApp()
	const db = app.get(DatabaseService)

	await resetDatabase(db)
	app.get(ProbeService).reset()

	// Every route needs a signed in user now. An admin, because the audit log is admin only.
	const admin = await createSession(app, { role: 'admin' })

	return {
		app,
		db,
		admin,
		probes: app.get(ProbeService),
		http: () => withBearer(app, admin.accessToken),
		stop: async () => {
			settings.restore()
			await app.close()
		},
	}
}

describe('Audit log, switched on (e2e)', () => {
	let ctx: Awaited<ReturnType<typeof startApp>>

	beforeAll(async () => {
		ctx = await startApp({ AUDIT_LOG_ENABLED: 'true' })
	})

	afterAll(() => ctx.stop())

	it('records create, update and delete with the data before and after', async () => {
		const created = await ctx.http().post('/api/v1/probe').send({ title: 'First' }).expect(201)
		const id: string = created.body.result.id

		await ctx.http().patch(`/api/v1/probe/${id}`).send({ title: 'Renamed' }).expect(200)
		await ctx.http().delete(`/api/v1/probe/${id}`).expect(200)

		const { body } = await ctx
			.http()
			.get(`/api/v1/audit-logs?entity=probe&entityId=${id}`)
			.expect(200)
		const rows: AuditRow[] = body.result.slice().reverse()

		expect(rows.map(row => row.action)).toEqual(['CREATE', 'UPDATE', 'DELETE'])
		expect(rows[0]).toMatchObject({
			oldData: null,
			newData: { title: 'First' },
			actor: `user:${ctx.admin.userId}`,
		})
		expect(rows[1]).toMatchObject({ oldData: { title: 'First' }, newData: { title: 'Renamed' } })
		expect(rows[2]).toMatchObject({ oldData: { title: 'Renamed' }, newData: null })
		expect(rows[0]?.requestId).toBe(created.body.requestId)
	})

	it('filters by action and pages the results', async () => {
		await ctx.db.auditLog.deleteMany()
		for (const title of ['a', 'b'])
			await ctx.http().post('/api/v1/probe').send({ title }).expect(201)

		const creates = await ctx.http().get('/api/v1/audit-logs?action=CREATE&limit=1').expect(200)

		expect(creates.body.result).toHaveLength(1)
		expect(creates.body.pagination).toMatchObject({ total: 2, totalPages: 2 })

		const updates = await ctx.http().get('/api/v1/audit-logs?action=UPDATE').expect(200)

		expect(updates.body.result).toHaveLength(0)
		await ctx.http().get('/api/v1/audit-logs?action=EXPLODE').expect(400)
	})

	it('records nothing for a change that fails', async () => {
		await ctx.db.auditLog.deleteMany()
		await ctx
			.http()
			.patch('/api/v1/probe/00000000-0000-4000-8000-000000000000')
			.send({ title: 'x' })
			.expect(404)

		expect(await ctx.db.auditLog.count()).toBe(0)
	})
})

describe('Audit log, who made the change (e2e)', () => {
	it('records the signed in user as the actor when the service key guard is on', async () => {
		const ctx = await startApp({ AUDIT_LOG_ENABLED: 'true', API_KEY: 'secret-key' })

		try {
			await ctx
				.http()
				.post('/api/v1/probe')
				.set('x-api-key', 'secret-key')
				.send({ title: 'Keyed' })
				.expect(201)

			expect(await ctx.db.auditLog.findFirst({ where: { entity: 'probe' } })).toMatchObject({
				actor: `user:${ctx.admin.userId}`,
			})
		} finally {
			await ctx.stop()
		}
	})
})

describe('Audit log, switched off (e2e)', () => {
	it('still makes the change, but writes no audit row', async () => {
		const ctx = await startApp({ AUDIT_LOG_ENABLED: 'false' })

		try {
			await ctx.http().post('/api/v1/probe').send({ title: 'Quiet' }).expect(201)

			expect(ctx.probes.count()).toBe(1)
			expect(await ctx.db.auditLog.count()).toBe(0)
		} finally {
			await ctx.stop()
		}
	})
})
