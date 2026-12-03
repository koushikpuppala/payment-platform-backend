import { mkdirSync } from 'node:fs'
import { captureException } from '@sentry/nestjs'
import { Injectable, type LoggerService as NestLogger, type OnModuleDestroy } from '@nestjs/common'
import winston from 'winston'
import 'winston-daily-rotate-file'
import { Configuration } from '../../config/configuration.js'
import type { AuditLogLine, LogEntry, LogLevel } from '../../types/logger.js'
import { getRequestId } from '../context/requestContext.js'
import { redact } from '../utils/redact.js'

/**
 * One logger for the whole app, also used for Nest's own messages (see `app.useLogger` in main.ts). It is
 * always on. Built on Winston:
 *  - the console gets readable lines in development and one JSON object per line in production,
 *  - unless LOG_TO_FILE=false, daily rotating files are also written to LOG_DIR:
 *    application-DATE.log (everything, kept 30 days), error-DATE.log (errors, 30 days) and
 *    audit-DATE.log (the audit log, 90 days).
 * Every method takes a message and then, in any order: an Error, a context name (string) and a meta object.
 *   logger.error('Could not save', error, 'NotesService', { noteId })
 * Secrets in meta are redacted, and the request id is added automatically.
 */
@Injectable()
export class LoggerService implements NestLogger, OnModuleDestroy {
	private readonly app: winston.Logger
	private readonly auditChannel: winston.Logger

	constructor(protected readonly config: Configuration) {
		this.app = winston.createLogger({ level: config.logLevel, transports: this.appTransports() })
		this.auditChannel = winston.createLogger({ level: 'info', transports: this.auditTransports() })
	}

	debug(message: unknown, ...params: unknown[]) {
		this.write('debug', message, params)
	}

	verbose(message: unknown, ...params: unknown[]) {
		this.write('debug', message, params)
	}

	log(message: unknown, ...params: unknown[]) {
		this.write('info', message, params)
	}

	info(message: unknown, ...params: unknown[]) {
		this.write('info', message, params)
	}

	warn(message: unknown, ...params: unknown[]) {
		this.write('warn', message, params)
	}

	error(message: unknown, ...params: unknown[]) {
		this.write('error', message, params)
	}

	/** Writes one line to the audit channel (the audit file, or the console when LOG_TO_FILE=false). */
	audit(line: AuditLogLine) {
		this.auditChannel.info({
			message: `${line.action} ${line.entity} ${line.entityId}`,
			channel: 'audit',
			requestId: getRequestId(),
			...(redact(line) as object),
		})
	}

	onModuleDestroy() {
		this.app.close()
		this.auditChannel.close()
	}

	// Overridable, so a test can capture the output instead of writing files.
	protected appTransports(): winston.transport[] {
		const transports: winston.transport[] = [
			new winston.transports.Console({ format: this.consoleFormat() }),
		]

		if (this.config.logToFile) {
			transports.push(
				this.rotatingFile('application', '30d'),
				this.rotatingFile('error', '30d', 'error'),
			)
		}

		return transports
	}

	protected auditTransports(): winston.transport[] {
		// Without files the audit lines still reach the console, tagged channel=audit, for a log collector.
		return this.config.logToFile
			? [this.rotatingFile('audit', '90d')]
			: [new winston.transports.Console({ format: winston.format.json() })]
	}

	private rotatingFile(name: string, keep: string, level?: string): winston.transport {
		mkdirSync(this.config.logDir, { recursive: true })

		return new winston.transports.DailyRotateFile({
			dirname: this.config.logDir,
			filename: `${name}-%DATE%.log`,
			datePattern: 'YYYY-MM-DD',
			maxFiles: keep,
			maxSize: '20m',
			level,
			format: winston.format.json(),
		})
	}

	private consoleFormat() {
		return this.config.production
			? winston.format.json()
			: winston.format.printf(info => this.pretty(info as unknown as LogEntry))
	}

	private write(level: LogLevel, message: unknown, params: unknown[]) {
		const { error, strings, meta } = this.sort(params)

		// Nest calls error(message, stack, context). Our own calls pass just a context.
		const context = strings.length > 1 ? strings[1] : strings[0]
		const stack = strings.length > 1 ? strings[0] : error?.stack

		const entry: LogEntry = {
			time: new Date().toISOString(),
			level,
			message: typeof message === 'string' ? message : JSON.stringify(redact(message)),
			context,
			requestId: getRequestId(),
			error: error?.message,
			stack: this.config.production ? undefined : stack,
			meta: meta ? redact(meta) : undefined,
		}

		this.app.log(level, entry.message, { ...entry, message: undefined, level: undefined })

		if (level === 'error' && this.config.sentry.enabled)
			captureException(error ?? new Error(entry.message), {
				extra: { context, requestId: entry.requestId },
			})
	}

	private sort(params: unknown[]) {
		const strings: string[] = []
		let error: Error | undefined
		let meta: object | undefined

		for (const param of params) {
			if (param instanceof Error) error = param
			else if (typeof param === 'string') strings.push(param)
			else if (param && typeof param === 'object') meta = param
		}

		return { error, strings, meta }
	}

	private pretty(entry: LogEntry): string {
		const parts = [
			entry.time,
			entry.level.toUpperCase().padEnd(5),
			entry.context ? `[${entry.context}]` : '',
			entry.message,
			entry.requestId ? `(${entry.requestId})` : '',
			entry.error ? `error="${entry.error}"` : '',
			entry.meta ? JSON.stringify(entry.meta) : '',
			entry.stack ? `\n${entry.stack}` : '',
		]

		return parts.filter(Boolean).join(' ')
	}
}
