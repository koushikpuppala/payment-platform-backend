import type { GatewayFailureCode } from '../../types/gateway.js'

/** A provider call that failed. `code` and `safeMessage` are stored on the attempt, never the raw response. */
export class GatewayFailure extends Error {
	constructor(
		readonly code: GatewayFailureCode,
		readonly safeMessage: string,
	) {
		super(safeMessage)
		this.name = 'GatewayFailure'
	}
}
