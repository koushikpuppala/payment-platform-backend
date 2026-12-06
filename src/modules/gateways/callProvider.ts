import { GatewayFailure } from './gatewayFailure.js'

/**
 * Runs one provider call with a hard time limit (spec 0006 child 0002, AC-7). The call gets an AbortSignal
 * so a well behaved SDK stops, and the wait ends at the limit even when the SDK ignores the signal. Any
 * failure becomes a GatewayFailure with a safe message: no raw provider response leaves this function.
 */
export const callProvider = async <T>(
	timeoutMs: number,
	call: (signal: AbortSignal) => Promise<T>,
): Promise<T> => {
	const controller = new AbortController()
	let timer: NodeJS.Timeout | undefined

	const timedOut = new Promise<never>((_, reject) => {
		timer = setTimeout(() => {
			controller.abort()
			reject(new GatewayFailure('timeout', 'The payment provider did not answer in time.'))
		}, timeoutMs)
	})

	try {
		return await Promise.race([call(controller.signal), timedOut])
	} catch (error) {
		if (error instanceof GatewayFailure) throw error

		throw new GatewayFailure('provider_error', 'The payment provider refused the request.')
	} finally {
		clearTimeout(timer)
	}
}
