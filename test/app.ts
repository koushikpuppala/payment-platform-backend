import type { INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { AppModule } from '../src/app.module.js'
import { Clock } from '../src/common/clock/clock.js'
import { configureApp } from '../src/bootstrap.js'
import { MAIL_TRANSPORT } from '../src/modules/mail/mail.constants.js'
import { GatewayRegistry } from '../src/modules/gateways/gatewayRegistry.js'
import { Mailbox } from './helpers/mailbox.js'
import { ProbeModule } from './probe/probe.module.js'

/**
 * Starts the whole app, the same way main.ts does, for tests that call it over HTTP. It also mounts the
 * test only ProbeModule: a protected, audited route to test the shared plumbing against. `probe: false`
 * leaves it out, which gives exactly the app that ships (the contract test compares its document). `clock` swaps in
 * a `TestClock` the test can move.
 */
export const createApp = async (
	options: {
		probe?: boolean
		clock?: Clock
		gateways?: Pick<GatewayRegistry, 'has' | 'get'>
		mailbox?: Mailbox
	} = {},
): Promise<INestApplication> => {
	const { probe = true, clock, gateways, mailbox = new Mailbox() } = options
	const builder = Test.createTestingModule({
		imports: probe ? [AppModule, ProbeModule] : [AppModule],
	})
	// A test clock replaces the real one everywhere, so a test moves time instead of waiting.
	const withClock = clock ? builder.overrideProvider(Clock).useValue(clock) : builder
	// A fake gateway registry replaces the real one, so no test ever reaches a provider.
	const withGateways = gateways
		? withClock.overrideProvider(GatewayRegistry).useValue(gateways)
		: withClock
	// Mail goes to an in memory list in every test app, so no test sends real mail (spec 0007 child 0002 AC-12).
	const moduleRef = await withGateways.overrideProvider(MAIL_TRANSPORT).useValue(mailbox).compile()
	// Same option as main.ts: webhook routes read the exact request bytes from `req.rawBody`.
	const app = moduleRef.createNestApplication({ rawBody: true })

	configureApp(app)
	await app.init()

	return app
}
