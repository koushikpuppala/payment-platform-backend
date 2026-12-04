import type { INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { AppModule } from '../src/app.module.js'
import { configureApp } from '../src/bootstrap.js'
import { ProbeModule } from './probe/probe.module.js'

/**
 * Starts the whole app, the same way main.ts does, for tests that call it over HTTP. It also mounts the
 * test only ProbeModule: a protected, audited route to test the shared plumbing against.
 */
export const createApp = async (): Promise<INestApplication> => {
	const moduleRef = await Test.createTestingModule({ imports: [AppModule, ProbeModule] }).compile()
	// Same option as main.ts: webhook routes read the exact request bytes from `req.rawBody`.
	const app = moduleRef.createNestApplication({ rawBody: true })

	configureApp(app)
	await app.init()

	return app
}
