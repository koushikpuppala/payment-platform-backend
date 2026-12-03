export type LogLevel = 'debug' | 'info' | 'warn' | 'error'

export type LogEntry = {
	time: string
	level: LogLevel
	message: string
	context?: string
	requestId?: string
	error?: string
	stack?: string
	meta?: unknown
}

/** One line of the audit file: a change, with who and where it came from. */
export type AuditLogLine = {
	action: string
	entity: string
	entityId: string
	actor?: string
	ip?: string
	userAgent?: string
	oldData?: unknown
	newData?: unknown
}
