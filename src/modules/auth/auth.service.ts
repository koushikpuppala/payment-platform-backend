import { Injectable } from '@nestjs/common'
import { Clock } from '../../common/clock/clock.js'
import { AppException } from '../../common/errors/appException.js'
import { LoggerService } from '../../common/logger/logger.service.js'
import { DatabaseService } from '../../database/database.service.js'
import { isUniqueViolation } from '../../database/databaseErrors.js'
import { Configuration } from '../../config/configuration.js'
import { UserStatus, UserTokenType } from '../../generated/prisma/client.js'
import type { AuditEntry } from '../../types/audit.js'
import { AuditLogService } from '../auditLog/auditLog.service.js'
import { MailService } from '../mail/mail.service.js'
import type { AuthContext, AuthResult, AuthUser, RefreshResult } from '../../types/auth.js'
import type { RequestInfo } from '../../types/request.js'
import { toAuthUser } from './auth.mapper.js'
import type { LoginDto } from './dto/login.dto.js'
import type { RegisterDto } from './dto/register.dto.js'
import { normaliseEmail } from '../../common/utils/normaliseEmail.js'
import { LoginLockService } from './loginLock.service.js'
import { PasswordService } from './password.service.js'
import { SessionService } from './session.service.js'
import { TokenLinkService } from './tokenLink.service.js'

const CONTEXT = 'AuthService'

/**
 * Register, sign in and `me` (spec 0005 AC-1 to AC-4, AC-11). Outcomes are logged with a code and the user id,
 * never with an email, password, token or hash (AC-15).
 *
 * Row 13 (audit trail) adds an audit write inside the register and sign in transactions. The places are marked
 * `// Row 13:` below, so it plugs in without reshaping the flows.
 */
@Injectable()
export class AuthService {
	constructor(
		private readonly db: DatabaseService,
		private readonly passwords: PasswordService,
		private readonly sessions: SessionService,
		private readonly clock: Clock,
		private readonly logger: LoggerService,
		private readonly audit: AuditLogService,
		private readonly config: Configuration,
		private readonly tokens: TokenLinkService,
		private readonly locks: LoginLockService,
		private readonly mail: MailService,
	) {}

	/** Creates the user, the customer and the first session in one transaction. Only the `customer` role is possible. */
	async register(dto: RegisterDto, info: RequestInfo): Promise<AuthResult> {
		const email = normaliseEmail(dto.email)
		const name = dto.name.trim()
		// Hashing takes tens of milliseconds, so it runs before the transaction opens, not inside it.
		const passwordHash = await this.passwords.hash(dto.password)
		const now = this.clock.now()
		const entries: AuditEntry[] = []
		let verifyToken = ''

		try {
			const { user, session } = await this.db.$transaction(async tx => {
				entries.length = 0

				const role = await tx.role.findUnique({ where: { name: 'customer' } })

				// An empty database: the roles come from the reference data seed, not from a migration.
				if (!role)
					throw new Error('The customer role is missing. Run `pnpm db:seed` once on this database.')

				const user = await tx.user.create({
					data: {
						email,
						passwordHash,
						roleId: role.id,
						createdAt: now,
						customer: { create: { name, createdAt: now } },
					},
					include: { role: true, customer: true },
				})
				const session = await this.sessions.create(tx, user.id, info, now)

				// No email, name or hash in the rows (spec 0007 child 0001 AC-4).
				entries.push(
					{
						action: 'CREATE',
						entity: 'user',
						entityId: user.id,
						newData: { roleName: 'customer', customerId: user.customer?.id },
						actor: `user:${user.id}`,
					},
					this.signInEntry(session.id, user.id),
				)
				await this.audit.recordInTransaction(tx, entries)

				// The verification link lives in the same transaction as the account (spec 0007 child 0002 AC-1).
				verifyToken = await this.tokens.issue(
					tx,
					user.id,
					UserTokenType.EMAIL_VERIFICATION,
					this.config.verifyTokenTtlHours * 3_600_000,
					now,
				)

				return { user, session }
			})
			this.audit.announce(entries)

			// Sent after the commit and not waited for: a slow or failed mail never fails a registration.
			void this.mail.sendVerification(user.email, verifyToken, user.id)

			this.outcome('register_ok', user.id)

			return {
				user: toAuthUser(user),
				tokens: await this.sessions.issueTokens(user.id, session, now),
			}
		} catch (error) {
			// The unique index on `users.email` decides a race between two registrations, not a read first.
			if (isUniqueViolation(error)) {
				this.outcome('register_email_taken')

				throw new AppException('EMAIL_TAKEN', 'An account with this email already exists.')
			}

			throw error
		}
	}

	/**
	 * Checks the credentials and starts a session. A wrong password and an unknown email give the same answer,
	 * and an unknown email still pays for one Argon2id check, so the two take about the same time (AC-4).
	 */
	async login(dto: LoginDto, info: RequestInfo): Promise<AuthResult> {
		const user = await this.db.user.findUnique({
			where: { email: normaliseEmail(dto.email) },
			include: { role: true, customer: true },
		})
		const now = this.clock.now()
		// The lock is checked first, but the password is still checked: the time spent is the same either way.
		const locked = this.locks.isLocked(user?.lockedUntil, now)
		const valid = user
			? await this.passwords.verify(user.passwordHash, dto.password)
			: await this.passwords.verifyDummy(dto.password)

		if (!user || locked || !valid) {
			// A wrong password counts toward the lock. A guess during a lock changes nothing (spec 0007 child 0002 AC-8).
			if (user && !locked && !valid) await this.locks.recordFailure(user.id, now)

			this.outcome(locked ? 'login_locked' : 'login_invalid_credentials')

			throw new AppException('INVALID_CREDENTIALS', 'The email or password is not right.')
		}

		// Only someone who knows the password learns the account is suspended.
		if (user.status === UserStatus.SUSPENDED) {
			this.outcome('login_suspended', user.id)

			throw new AppException('ACCOUNT_SUSPENDED', 'This account is suspended.')
		}

		const entries: AuditEntry[] = []
		const session = await this.db.$transaction(async tx => {
			entries.length = 0

			// A good sign in ends any run of bad ones.
			await tx.user.updateMany({
				where: {
					id: user.id,
					OR: [{ failedLoginCount: { gt: 0 } }, { lockedUntil: { not: null } }],
				},
				data: { failedLoginCount: 0, lockedUntil: null },
			})

			const created = await this.sessions.create(tx, user.id, info, now)

			entries.push(this.signInEntry(created.id, user.id))
			await this.audit.recordInTransaction(tx, entries)

			return created
		})

		this.audit.announce(entries)

		this.outcome('login_ok', user.id)

		return {
			user: toAuthUser(user),
			tokens: await this.sessions.issueTokens(user.id, session, now),
		}
	}

	/** A new access token and a new refresh token for a refresh token that is still current (AC-8, AC-9). */
	async refresh(refreshToken: string): Promise<RefreshResult> {
		return { tokens: await this.sessions.refresh(refreshToken) }
	}

	/** Ends the session of this refresh token. Quiet for an unknown or ended token (AC-10). */
	async logout(refreshToken: string): Promise<void> {
		await this.sessions.logout(refreshToken)
	}

	/** The signed in user. `name` is the customer name, or null for staff and admin. */
	async me(auth: AuthContext): Promise<AuthUser> {
		const user = await this.db.user.findUnique({
			where: { id: auth.userId },
			include: { role: true, customer: true },
		})

		// The guard just proved this user exists, so this is a user removed between two reads.
		if (!user) throw new AppException('UNAUTHORIZED', 'Sign in again.')

		return toAuthUser(user)
	}

	private outcome(outcome: string, userId?: string) {
		this.logger.info('Auth outcome', CONTEXT, { outcome, userId })
	}

	// One row per sign in: the session is the entity, the user the actor.
	private signInEntry(sessionId: string, userId: string): AuditEntry {
		return {
			action: 'SIGN_IN',
			entity: 'session',
			entityId: sessionId,
			newData: { userId },
			actor: `user:${userId}`,
		}
	}
}
