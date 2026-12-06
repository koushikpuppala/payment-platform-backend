import { Injectable } from '@nestjs/common'
import { Clock } from '../../common/clock/clock.js'
import { AppException } from '../../common/errors/appException.js'
import { LoggerService } from '../../common/logger/logger.service.js'
import { normaliseEmail } from '../../common/utils/normaliseEmail.js'
import { Configuration } from '../../config/configuration.js'
import { DatabaseService } from '../../database/database.service.js'
import { SessionRevokeReason, UserStatus, UserTokenType } from '../../generated/prisma/client.js'
import type { AuditEntry } from '../../types/audit.js'
import type { AuthContext } from '../../types/auth.js'
import { AuditLogService } from '../auditLog/auditLog.service.js'
import { MailService } from '../mail/mail.service.js'
import type { ChangePasswordDto, ResetPasswordDto } from './dto/account.dto.js'
import { LoginLockService } from './loginLock.service.js'
import { PasswordService } from './password.service.js'
import { TokenLinkService } from './tokenLink.service.js'

const CONTEXT = 'AccountService'
const HOUR_MS = 3_600_000
const MINUTE_MS = 60_000
const RESEND_LIMIT = 3

/**
 * Account recovery and session security (spec 0007 child 0002): verify email, forgot and reset password, change
 * password and sign out everywhere. Links are single use and stored hashed (`TokenLinkService`), every change is
 * audited in its own transaction, and mail never delays or changes an answer (`MailService` does not throw).
 */
@Injectable()
export class AccountService {
	constructor(
		private readonly db: DatabaseService,
		private readonly config: Configuration,
		private readonly clock: Clock,
		private readonly tokens: TokenLinkService,
		private readonly passwords: PasswordService,
		private readonly locks: LoginLockService,
		private readonly mail: MailService,
		private readonly audit: AuditLogService,
		private readonly logger: LoggerService,
	) {}

	/** Uses a verification token once and marks the address verified. Any bad token is the same `TOKEN_INVALID`. */
	async verifyEmail(token: string): Promise<void> {
		const now = this.clock.now()
		const entries: AuditEntry[] = []

		await this.db.$transaction(async tx => {
			entries.length = 0

			const userId = await this.tokens.consume(tx, token, UserTokenType.EMAIL_VERIFICATION, now)

			if (!userId) throw this.tokenInvalid()

			await tx.user.updateMany({
				where: { id: userId, emailVerifiedAt: null },
				data: { emailVerifiedAt: now },
			})
			entries.push({
				action: 'EMAIL_VERIFY',
				entity: 'user',
				entityId: userId,
				newData: {},
				actor: `user:${userId}`,
			})
			await this.audit.recordInTransaction(tx, entries)
		})
		this.audit.announce(entries)
	}

	/** Sends a fresh verification mail. At most 3 an hour per user, counted here because the throttler cannot see the user. */
	async resendVerification(auth: AuthContext): Promise<void> {
		const now = this.clock.now()
		const issued = await this.db.$transaction(async tx => {
			const user = await tx.user.findUnique({
				where: { id: auth.userId },
				select: { email: true, emailVerifiedAt: true },
			})

			if (!user) throw new AppException('UNAUTHORIZED', 'Sign in again.')

			if (user.emailVerifiedAt)
				throw new AppException('EMAIL_ALREADY_VERIFIED', 'This email address is already verified.')

			const recent = await tx.userToken.count({
				where: {
					userId: auth.userId,
					type: UserTokenType.EMAIL_VERIFICATION,
					createdAt: { gte: new Date(now.getTime() - HOUR_MS) },
				},
			})

			if (recent >= RESEND_LIMIT)
				throw new AppException('RATE_LIMITED', 'Too many mails. Try again later.')

			const token = await this.tokens.issue(
				tx,
				auth.userId,
				UserTokenType.EMAIL_VERIFICATION,
				this.config.verifyTokenTtlHours * HOUR_MS,
				now,
			)

			return { email: user.email, token }
		})

		void this.mail.sendVerification(issued.email, issued.token, auth.userId)
	}

	/**
	 * Always returns at once, for every address. The token work and the mail run after the caller has its answer and
	 * are not waited for, so the response time shows nothing about whether the address has an account.
	 */
	forgotPassword(rawEmail: string): void {
		void this.issueReset(normaliseEmail(rawEmail)).catch(() => {
			this.logger.warn('Account outcome', CONTEXT, { outcome: 'forgot_password_failed' })
		})
	}

	/** Uses a reset token once: new password, lock cleared, every session ended, one audit row. */
	async resetPassword(dto: ResetPasswordDto): Promise<void> {
		// Hashed whether or not the token is good, so a bad token costs the same time as a good one.
		const passwordHash = await this.passwords.hash(dto.password)
		const now = this.clock.now()
		const entries: AuditEntry[] = []

		await this.db.$transaction(async tx => {
			entries.length = 0

			const userId = await this.tokens.consume(tx, dto.token, UserTokenType.PASSWORD_RESET, now)

			if (!userId) throw this.tokenInvalid()

			const user = await tx.user.findUnique({ where: { id: userId }, select: { status: true } })

			// A suspended account cannot be recovered by mail. The token stays unused (this rolls back).
			if (user?.status !== UserStatus.ACTIVE) throw this.tokenInvalid()

			await tx.user.update({
				where: { id: userId },
				data: { passwordHash, failedLoginCount: 0, lockedUntil: null },
			})

			const revoked = await tx.session.updateMany({
				where: { userId, revokedAt: null },
				data: { revokedAt: now, revokedReason: SessionRevokeReason.PASSWORD_RESET },
			})

			entries.push({
				action: 'PASSWORD_RESET',
				entity: 'user',
				entityId: userId,
				newData: { revokedSessions: revoked.count },
				actor: `user:${userId}`,
			})
			await this.audit.recordInTransaction(tx, entries)
		})
		this.audit.announce(entries)
	}

	/** Changes the password of the signed in user and ends their other sessions. A wrong current password counts toward the lock. */
	async changePassword(auth: AuthContext, dto: ChangePasswordDto): Promise<void> {
		const user = await this.db.user.findUnique({
			where: { id: auth.userId },
			select: { passwordHash: true, lockedUntil: true },
		})

		if (!user) throw new AppException('UNAUTHORIZED', 'Sign in again.')

		const now = this.clock.now()

		// A locked account takes no more guesses, from a stolen session or anyone else.
		if (this.locks.isLocked(user.lockedUntil, now))
			throw new AppException('CURRENT_PASSWORD_WRONG', 'The current password is not right.')

		if (!(await this.passwords.verify(user.passwordHash, dto.currentPassword))) {
			// A stolen session is otherwise a free guessing oracle for the real password.
			await this.locks.recordFailure(auth.userId, now)

			throw new AppException('CURRENT_PASSWORD_WRONG', 'The current password is not right.')
		}

		if (dto.newPassword === dto.currentPassword)
			throw new AppException(
				'UNPROCESSABLE',
				'Choose a password that is different from the current one.',
			)

		const passwordHash = await this.passwords.hash(dto.newPassword)
		const entries: AuditEntry[] = []

		await this.db.$transaction(async tx => {
			entries.length = 0

			await tx.user.update({
				where: { id: auth.userId },
				data: { passwordHash, failedLoginCount: 0, lockedUntil: null },
			})
			await this.tokens.voidLive(tx, auth.userId, UserTokenType.PASSWORD_RESET, now)

			const revoked = await tx.session.updateMany({
				where: { userId: auth.userId, revokedAt: null, id: { not: auth.sessionId } },
				data: { revokedAt: now, revokedReason: SessionRevokeReason.PASSWORD_CHANGE },
			})

			entries.push({
				action: 'PASSWORD_CHANGE',
				entity: 'user',
				entityId: auth.userId,
				newData: { revokedOtherSessions: revoked.count },
				actor: `user:${auth.userId}`,
			})
			await this.audit.recordInTransaction(tx, entries)
		})
		this.audit.announce(entries)
	}

	/** Ends every live session of the user, the caller's included. */
	async logoutAll(auth: AuthContext): Promise<void> {
		const now = this.clock.now()
		const entries: AuditEntry[] = []

		await this.db.$transaction(async tx => {
			entries.length = 0

			const revoked = await tx.session.updateMany({
				where: { userId: auth.userId, revokedAt: null },
				data: { revokedAt: now, revokedReason: SessionRevokeReason.LOGOUT_ALL },
			})

			entries.push({
				action: 'SIGN_OUT_ALL',
				entity: 'user',
				entityId: auth.userId,
				newData: { revokedSessions: revoked.count },
				actor: `user:${auth.userId}`,
			})
			await this.audit.recordInTransaction(tx, entries)
		})
		this.audit.announce(entries)
	}

	// The work behind forgot password. An unknown or suspended address creates and sends nothing.
	private async issueReset(email: string): Promise<void> {
		const user = await this.db.user.findUnique({
			where: { email },
			select: { id: true, status: true },
		})

		if (!user || user.status !== UserStatus.ACTIVE) return

		const now = this.clock.now()
		const token = await this.db.$transaction(tx =>
			this.tokens.issue(
				tx,
				user.id,
				UserTokenType.PASSWORD_RESET,
				this.config.resetTokenTtlMinutes * MINUTE_MS,
				now,
			),
		)

		await this.mail.sendPasswordReset(email, token, user.id)
	}

	private tokenInvalid(): AppException {
		return new AppException('TOKEN_INVALID', 'This link is not valid any more. Ask for a new one.')
	}
}
