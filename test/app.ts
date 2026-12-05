import type { INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { AppModule } from '../src/app.module.js'
import { configureApp } from '../src/bootstrap.js'
import { ProbeModule } from './probe/probe.module.js'

/**
 * Starts the whole app, the same way main.ts does, for tests that call it over HTTP. It also mounts the
 * test only ProbeModule: a protected, audited route to test the shared plumbing against. `probe: false`
 * leaves it out, which gives exactly the app that ships (the contract test compares its document).
 */
export const createApp = async (options: { probe?: boolean } = {}): Promise<INestApplication> => {
	const { probe = true } = options
	const moduleRef = await Test.createTestingModule({
		imports: probe ? [AppModule, ProbeModule] : [AppModule],
	}).compile()
	// Same option as main.ts: webhook routes read the exact request bytes from `req.rawBody`.
	const app = moduleRef.createNestApplication({ rawBody: true })

	configureApp(app)
	await app.init()

	return app
}
