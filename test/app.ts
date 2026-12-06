import type { INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { AppModule } from '../src/app.module.js'
import { Clock } from '../src/common/clock/clock.js'
import { configureApp } from '../src/bootstrap.js'
import { GatewayRegistry } from '../src/modules/gateways/gatewayRegistry.js'
import { ProbeModule } from './probe/probe.module.js'

/**
 * Starts the whole app, the same way main.ts does, for tests that call it over HTTP. It also mounts the
 * test only ProbeModule: a protected, audited route to test the shared plumbing against. `probe: false`
 * leaves it out, which gives exactly the app that ships (the contract test compares its document). `clock` swaps in
 * a `TestClock` the test can move.
 */
export const createApp = async (
	options: { probe?: boolean; clock?: Clock; gateways?: Pick<GatewayRegistry, 'has' | 'get'> } = {},
): Promise<INestApplication> => {
	const { probe = true, clock, gateways } = options
	const builder = Test.createTestingModule({
		imports: probe ? [AppModule, ProbeModule] : [AppModule],
	})
	// A test clock replaces the real one everywhere, so a test moves time instead of waiting.
	const withClock = clock ? builder.overrideProvider(Clock).useValue(clock) : builder
	// A fake gateway registry replaces the real one, so no test ever reaches a provider.
	const moduleRef = await (gateways
		? withClock.overrideProvider(GatewayRegistry).useValue(gateways)
		: withClock
	).compile()
	// Same option as main.ts: webhook routes read the exact request bytes from `req.rawBody`.
	const app = moduleRef.createNestApplication({ rawBody: true })

	configureApp(app)
	await app.init()

	return app
}
