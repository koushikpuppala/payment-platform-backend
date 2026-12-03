import { AsyncLocalStorage } from 'node:async_hooks'
import type { RequestContextData } from '../../types/request.js'

/**
 * Holds data for the length of one request, so any code can read it without passing it around.
 * The logger uses it to add the request id to every line.
 */
export const requestContextStorage = new AsyncLocalStorage<RequestContextData>()

export const getRequestId = (): string | undefined => requestContextStorage.getStore()?.requestId
