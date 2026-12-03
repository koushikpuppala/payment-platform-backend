import type { INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { AppModule } from '../src/app.module.js'
import { configureApp } from '../src/bootstrap.js'

/** Starts the whole app, the same way main.ts does, for tests that call it over HTTP. */
export const createApp = async (): Promise<INestApplication> => {
	const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile()
	const app = moduleRef.createNestApplication()

	configureApp(app)
	await app.init()

	return app
}
