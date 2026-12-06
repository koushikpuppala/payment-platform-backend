import { callProvider } from './callProvider.js'
import { GatewayFailure } from './gatewayFailure.js'

describe('callProvider', () => {
	it('returns what the call returns', async () => {
		await expect(callProvider(100, async () => 'ok')).resolves.toBe('ok')
	})

	it('fails with a timeout when the call never answers, and aborts the signal', async () => {
		let aborted = false

		const result = callProvider(30, signal => {
			signal.addEventListener('abort', () => {
				aborted = true
			})

			return new Promise<string>(() => {})
		})

		await expect(result).rejects.toMatchObject({ code: 'timeout' })
		expect(aborted).toBe(true)
	})

	it('turns any other error into a provider_error with a safe message', async () => {
		const error = await callProvider(100, async () => {
			throw new Error('card_declined sk_live_secret')
		}).catch((caught: unknown) => caught)

		expect(error).toBeInstanceOf(GatewayFailure)
		expect(error).toMatchObject({ code: 'provider_error' })
		expect((error as GatewayFailure).safeMessage).not.toContain('sk_live')
	})
})
