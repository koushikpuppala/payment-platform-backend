import type { Clock } from '../../common/clock/clock.js'
import { AppException } from '../../common/errors/appException.js'
import type { Configuration } from '../../config/configuration.js'
import type { MailService } from '../mail/mail.service.js'
import type { LoginLockService } from './loginLock.service.js'
import type { TokenLinkService } from './tokenLink.service.js'
import type { AuditLogService } from '../auditLog/auditLog.service.js'
import type { LoggerService } from '../../common/logger/logger.service.js'
import type { DatabaseService } from '../../database/database.service.js'
import type { AuthContext } from '../../types/auth.js'
import type { RequestInfo } from '../../types/request.js'
import { AuthService } from './auth.service.js'
import type { PasswordService } from './password.service.js'
import type { SessionService } from './session.service.js'

const NOW = new Date('2026-12-05T10:00:00.000Z')
const INFO: RequestInfo = { clientIp: '198.51.100.7', userAgent: 'Browser/1.0', trusted: true }
const TOKENS = {
	accessToken: 'a',
	accessTokenExpiresIn: 900,
	refreshToken: 'r',
	refreshTokenExpiresIn: 604_800,
}

const userRow = (change: object = {}) => ({
	id: 'user-1',
	email: 'asha@example.com',
	passwordHash: '$argon2id$stored',
	status: 'ACTIVE',
	role: { name: 'customer' },
	customer: { name: 'Asha', emailVerified: false },
	emailVerifiedAt: null,
	lockedUntil: null,
	...change,
})

const build = (
	options: {
		role?: object | null
		found?: object | null
		createError?: unknown
		passwordOk?: boolean
	} = {},
) => {
	const order: string[] = []
	const role = options.role === undefined ? { id: 'role-customer', name: 'customer' } : options.role
	const created = userRow()
	const tx = {
		role: { findUnique: vi.fn(async () => role) },
		user: {
			create: vi.fn(async () => {
				if (options.createError) throw options.createError

				return created
			}),
			updateMany: vi.fn(async () => ({ count: 0 })),
		},
	}
	const db = {
		$transaction: vi.fn(async (run: (client: typeof tx) => Promise<unknown>) => {
			order.push('transaction')

			return run(tx)
		}),
		user: {
			findUnique: vi.fn(async () => (options.found === undefined ? userRow() : options.found)),
		},
	}
	const passwords = {
		hash: vi.fn(async () => {
			order.push('hash')

			return '$argon2id$new'
		}),
		verify: vi.fn(async () => options.passwordOk ?? true),
		verifyDummy: vi.fn(async () => false as const),
	}
	const sessions = {
		create: vi.fn(async () => ({ id: 'session-1', expiresAt: NOW, refreshToken: 'r' })),
		issueTokens: vi.fn(async () => TOKENS),
	}
	const logger = { info: vi.fn() }
	const locks = {
		isLocked: vi.fn(() => false),
		recordFailure: vi.fn(async () => ({ counted: true, locked: false })),
	}
	const service = new AuthService(
		db as unknown as DatabaseService,
		passwords as unknown as PasswordService,
		sessions as unknown as SessionService,
		{ now: () => NOW } as unknown as Clock,
		logger as unknown as LoggerService,
		{ recordInTransaction: vi.fn(), announce: vi.fn() } as unknown as AuditLogService,
		{ verifyTokenTtlHours: 24 } as unknown as Configuration,
		{ issue: vi.fn(async () => 'verify-token') } as unknown as TokenLinkService,
		locks as unknown as LoginLockService,
		{ sendVerification: vi.fn(async () => undefined) } as unknown as MailService,
	)

	return { service, locks, db, tx, passwords, sessions, logger, order }
}

const refused = async (promise: Promise<unknown>) => {
	const error = await promise.then(
		() => null,
		(caught: unknown) => caught,
	)

	return error as AppException
}

// covers: spec 0005 AC-1, AC-2
describe('AuthService.register', () => {
	const dto = { name: '  Asha  ', email: ' Asha@Example.COM ', password: 'correct horse battery' }

	it('hashes the password before the transaction opens, never inside it', async () => {
		const { service, order } = build()

		await service.register(dto, INFO)

		expect(order).toEqual(['hash', 'transaction'])
	})

	it('creates the user with the customer role, the trimmed name, the lowercase email and the Clock time', async () => {
		const { service, tx } = build()

		await service.register(dto, INFO)

		expect(tx.user.create).toHaveBeenCalledWith(
			expect.objectContaining({
				data: expect.objectContaining({
					email: 'asha@example.com',
					passwordHash: '$argon2id$new',
					roleId: 'role-customer',
					createdAt: NOW,
					customer: { create: { name: 'Asha', createdAt: NOW } },
				}),
			}),
		)
	})

	it('can only ever make the customer role: it looks that role up by name', async () => {
		const { service, tx } = build()

		await service.register(dto, INFO)

		expect(tx.role.findUnique).toHaveBeenCalledWith({ where: { name: 'customer' } })
	})

	it('answers 409 EMAIL_TAKEN when the unique key on the email says so, and logs only the outcome', async () => {
		const { service, logger } = build({ createError: { code: 'P2002' } })
		const error = await refused(service.register(dto, INFO))

		expect(error).toBeInstanceOf(AppException)
		expect(error.code).toBe('EMAIL_TAKEN')
		expect(error.getStatus()).toBe(409)
		expect(logger.info).toHaveBeenCalledWith('Auth outcome', 'AuthService', {
			outcome: 'register_email_taken',
			userId: undefined,
		})
	})

	it('does not turn any other database failure into EMAIL_TAKEN: it is rethrown as it was', async () => {
		const failure = Object.assign(new Error('connection lost'), { code: 'P1001' })
		const { service } = build({ createError: failure })

		await expect(service.register(dto, INFO)).rejects.toBe(failure)
	})

	it('fails with a message that names the fix when the customer role is missing, and creates nothing', async () => {
		const { service, tx } = build({ role: null })

		await expect(service.register(dto, INFO)).rejects.toThrow(/pnpm db:seed/)
		expect(tx.user.create).not.toHaveBeenCalled()
	})

	it('starts the session in the same transaction, and answers with the user and the tokens', async () => {
		const { service, sessions } = build()
		const result = await service.register(dto, INFO)

		expect(sessions.create).toHaveBeenCalledWith(expect.anything(), 'user-1', INFO, NOW)
		expect(result).toEqual({
			user: {
				id: 'user-1',
				email: 'asha@example.com',
				role: 'customer',
				name: 'Asha',
				emailVerified: false,
			},
			tokens: TOKENS,
		})
	})

	it('logs the outcome and the user id, and nothing that is the email, the name or the password', async () => {
		const { service, logger } = build()

		await service.register(dto, INFO)

		const text = JSON.stringify(logger.info.mock.calls)

		expect(text).toContain('register_ok')
		expect(text).not.toMatch(/asha|Asha|correct horse|argon2/)
	})
})

// covers: spec 0005 AC-3, AC-4
describe('AuthService.login', () => {
	const dto = { email: '  ASHA@Example.com ', password: 'whatever it is' }

	it('looks the user up by the trimmed, lowercase email', async () => {
		const { service, db } = build()

		await service.login(dto, INFO)

		expect(db.user.findUnique).toHaveBeenCalledWith(
			expect.objectContaining({ where: { email: 'asha@example.com' } }),
		)
	})

	it('pays for one Argon2id check even when the email is unknown, so the two cases take the same time', async () => {
		const { service, passwords } = build({ found: null })
		const error = await refused(service.login(dto, INFO))

		expect(error.code).toBe('INVALID_CREDENTIALS')
		expect(passwords.verifyDummy).toHaveBeenCalledTimes(1)
		expect(passwords.verify).not.toHaveBeenCalled()
	})

	it('checks the real hash for a known email, and not the dummy one', async () => {
		const { service, passwords } = build({ passwordOk: false })

		await refused(service.login(dto, INFO))

		expect(passwords.verify).toHaveBeenCalledWith('$argon2id$stored', 'whatever it is')
		expect(passwords.verifyDummy).not.toHaveBeenCalled()
	})

	it('gives a wrong password and an unknown email the very same error, and starts no session', async () => {
		const wrong = build({ passwordOk: false })
		const unknown = build({ found: null })
		const [a, b] = await Promise.all([
			refused(wrong.service.login(dto, INFO)),
			refused(unknown.service.login(dto, INFO)),
		])

		expect([a.code, a.message, a.getStatus()]).toEqual([b.code, b.message, b.getStatus()])
		expect(wrong.sessions.create).not.toHaveBeenCalled()
		expect(unknown.sessions.create).not.toHaveBeenCalled()
	})

	it('tells a suspended user so only when the password is right', async () => {
		const right = build({ found: userRow({ status: 'SUSPENDED' }), passwordOk: true })
		const wrong = build({ found: userRow({ status: 'SUSPENDED' }), passwordOk: false })

		expect((await refused(right.service.login(dto, INFO))).code).toBe('ACCOUNT_SUSPENDED')
		expect((await refused(wrong.service.login(dto, INFO))).code).toBe('INVALID_CREDENTIALS')
		expect(right.sessions.create).not.toHaveBeenCalled()
	})

	it('starts one session from the Clock and answers with the user and the tokens', async () => {
		const { service, sessions, db } = build()
		const result = await service.login(dto, INFO)

		expect(db.$transaction).toHaveBeenCalledTimes(1)
		expect(sessions.create).toHaveBeenCalledWith(expect.anything(), 'user-1', INFO, NOW)
		expect(result.tokens).toEqual(TOKENS)
		expect(result.user).toEqual({
			id: 'user-1',
			email: 'asha@example.com',
			role: 'customer',
			name: 'Asha',
			emailVerified: false,
		})
	})

	it('logs outcome codes only: no email, no password, no hash', async () => {
		const failed = build({ passwordOk: false })
		const ok = build()

		await refused(failed.service.login(dto, INFO))
		await ok.service.login(dto, INFO)

		const text = JSON.stringify([...failed.logger.info.mock.calls, ...ok.logger.info.mock.calls])

		expect(text).toContain('login_invalid_credentials')
		expect(text).toContain('login_ok')
		expect(text).not.toMatch(/asha|whatever it is|argon2/i)
	})
})

// covers: spec 0005 AC-11
describe('AuthService.me', () => {
	const auth: AuthContext = {
		userId: 'user-1',
		role: 'customer',
		sessionId: 'session-1',
		permissions: [],
	}

	it('answers the id, email, role and the customer name', async () => {
		const { service } = build()

		await expect(service.me(auth)).resolves.toEqual({
			id: 'user-1',
			email: 'asha@example.com',
			role: 'customer',
			name: 'Asha',
			emailVerified: false,
		})
	})

	it('answers a null name for a user with no customer row (staff and admin)', async () => {
		const { service } = build({ found: userRow({ customer: null, role: { name: 'staff' } }) })

		await expect(service.me(auth)).resolves.toMatchObject({ role: 'staff', name: null })
	})

	it('answers 401 UNAUTHORIZED when the user was removed between the guard and here', async () => {
		const { service } = build({ found: null })
		const error = await refused(service.me(auth))

		expect(error.code).toBe('UNAUTHORIZED')
		expect(error.getStatus()).toBe(401)
	})

	it('never answers a field of the user row that is not in the contract', async () => {
		const { service } = build()
		const answer = await service.me(auth)

		expect(Object.keys(answer).sort()).toEqual(['email', 'emailVerified', 'id', 'name', 'role'])
	})
})
