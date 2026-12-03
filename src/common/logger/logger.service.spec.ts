import { Writable } from 'node:stream'
import winston from 'winston'
import type { Configuration } from '../../config/configuration.js'
import { requestContextStorage } from '../context/requestContext.js'
import { LoggerService } from './logger.service.js'

// Lines written by the logger, kept in memory instead of going to the console or to files.
const appLines: string[] = []
const auditLines: string[] = []

const memory = (lines: string[]) =>
	new winston.transports.Stream({
		format: winston.format.json(),
		stream: new Writable({
			write(chunk, _encoding, done) {
				lines.push(String(chunk))
				done()
			},
		}),
	})

class MemoryLogger extends LoggerService {
	protected override appTransports() {
		return [memory(appLines)]
	}

	protected override auditTransports() {
		return [memory(auditLines)]
	}
}

const logger = (overrides: Partial<Configuration> = {}) =>
	new MemoryLogger({
		logLevel: 'info',
		production: true,
		logToFile: false,
		logDir: 'logs',
		sentry: { enabled: false },
		...overrides,
	} as Configuration)

const lastLine = async (lines: string[], count: number) => {
	await vi.waitFor(() => expect(lines).toHaveLength(count))

	return JSON.parse(lines[count - 1] ?? '{}')
}

describe('LoggerService', () => {
	beforeEach(() => {
		appLines.length = 0
		auditLines.length = 0
	})

	it('writes one JSON object per line with the message, context and meta', async () => {
		logger().info('Hello', 'Greeter', { count: 2 })

		expect(await lastLine(appLines, 1)).toMatchObject({
			level: 'info',
			message: 'Hello',
			context: 'Greeter',
			meta: { count: 2 },
		})
	})

	it('hides secrets in the meta', async () => {
		logger().info('Login', { user: 'ada', password: 'hunter2', token: 'abc' })

		expect(await lastLine(appLines, 1)).toMatchObject({
			meta: { user: 'ada', password: '[REDACTED]', token: '[REDACTED]' },
		})
	})

	it('drops lines below the configured level', async () => {
		const log = logger({ logLevel: 'warn' })

		log.debug('too quiet')
		log.info('still too quiet')
		log.warn('loud enough')

		expect(await lastLine(appLines, 1)).toMatchObject({ level: 'warn', message: 'loud enough' })
	})

	it('adds the request id of the current request', async () => {
		requestContextStorage.run({ requestId: 'req-42' }, () => logger().info('In a request'))

		expect(await lastLine(appLines, 1)).toMatchObject({ requestId: 'req-42' })
	})

	it('logs an error with its message, and keeps the stack out of production logs', async () => {
		logger().error('Could not save', new Error('disk full'), 'NotesService')

		const line = await lastLine(appLines, 1)

		expect(line).toMatchObject({ level: 'error', error: 'disk full', context: 'NotesService' })
		expect(line.stack).toBeUndefined()
	})

	it('understands the arguments Nest passes: error(message, stack, context)', async () => {
		logger({ production: false }).error('Boom', 'Error: boom\n    at x', 'Bootstrap')

		expect(await lastLine(appLines, 1)).toMatchObject({
			context: 'Bootstrap',
			stack: 'Error: boom\n    at x',
		})
	})

	it('writes audit lines to the audit channel only, tagged and redacted', async () => {
		requestContextStorage.run({ requestId: 'req-7' }, () =>
			logger().audit({
				action: 'UPDATE',
				entity: 'note',
				entityId: 'n1',
				actor: 'api-key',
				newData: { title: 'New', apiKey: 'secret' },
			}),
		)

		expect(await lastLine(auditLines, 1)).toMatchObject({
			channel: 'audit',
			message: 'UPDATE note n1',
			requestId: 'req-7',
			actor: 'api-key',
			newData: { title: 'New', apiKey: '[REDACTED]' },
		})
		expect(appLines).toHaveLength(0)
	})
})
