import { Injectable } from '@nestjs/common'
import { TokenService } from '../../common/auth/token.service.js'
import { Clock } from '../../common/clock/clock.js'
import { AppException } from '../../common/errors/appException.js'
import { LoggerService } from '../../common/logger/logger.service.js'
import { Configuration } from '../../config/configuration.js'
import type { AuditEntry } from '../../types/audit.js'
import { AuditLogService } from '../auditLog/auditLog.service.js'
import { DatabaseService } from '../../database/database.service.js'
import { type Prisma, SessionRevokeReason, UserStatus } from '../../generated/prisma/client.js'
import type {
	CreatedSession,
	SessionForRefresh,
	SessionToIssue,
	SessionTokens,
} from '../../types/auth.js'
import type { RequestInfo } from '../../types/request.js'

const DAY_MS = 86_400_000
const CONTEXT = 'SessionService'

// What a refresh needs to know about a session and its user, read by a unique key or by the previous token hash.
const FOR_REFRESH = {
	id: true,
	userId: true,
	createdAt: true,
	expiresAt: true,
	revokedAt: true,
	rotatedAt: true,
	user: { select: { status: true } },
} as const

// The sessions column is text, but a user agent is capped so one request cannot store a huge string.
const USER_AGENT_MAX = 255

/**
 * The `sessions` table: one row per sign in. Spec 0005. Every time here comes from the `Clock` the caller
 * passes in as `now`, never from SQL `now()`.
 */
@Injectable()
export class SessionService {
	constructor(
		private readonly config: Configuration,
		private readonly tokens: TokenService,
		private readonly db: DatabaseService,
		private readonly clock: Clock,
		private readonly logger: LoggerService,
		private readonly audit: AuditLogService,
	) {}

	/**
	 * When a session stops working if it is not used: the earlier of `now` plus the idle days and the creation
	 * time plus the 30 day cap. The cap needs no column, it is derived from `created_at`.
	 */
	expiryFor(createdAt: Date, now: Date): Date {
		const idle = now.getTime() + this.config.sessionIdleDays * DAY_MS
		const cap = createdAt.getTime() + this.config.sessionMaxDays * DAY_MS

		return new Date(Math.min(idle, cap))
	}

	/** Whole seconds from `now` until `at`, never below zero. Counted on the backend so Next never uses its own clock. */
	secondsUntil(at: Date, now: Date): number {
		return Math.max(0, Math.floor((at.getTime() - now.getTime()) / 1000))
	}

	/** Inserts a session and returns it with the plain refresh token (the database keeps only its hash). */
	async create(
		client: Prisma.TransactionClient,
		userId: string,
		info: RequestInfo,
		now: Date,
	): Promise<CreatedSession> {
		const refresh = this.tokens.createRefreshToken()
		const expiresAt = this.expiryFor(now, now)

		const session = await client.session.create({
			data: {
				userId,
				refreshTokenHash: refresh.hash,
				expiresAt,
				lastUsedAt: now,
				ipAddress: info.clientIp || null,
				userAgent: info.userAgent.slice(0, USER_AGENT_MAX) || null,
				createdAt: now,
			},
			select: { id: true },
		})

		return { id: session.id, expiresAt, refreshToken: refresh.token }
	}

	/** Signs the access token for a session and counts both lifetimes in seconds. */
	async issueTokens(userId: string, session: SessionToIssue, now: Date): Promise<SessionTokens> {
		const access = await this.tokens.signAccessToken(userId, session.id)

		return {
			accessToken: access.token,
			accessTokenExpiresIn: access.expiresIn,
			refreshToken: session.refreshToken,
			refreshTokenExpiresIn: this.secondsUntil(session.expiresAt, now),
		}
	}

	/**
	 * Swaps a refresh token for a new access token and a new refresh token (spec 0005 AC-8, AC-9). Every refresh
	 * token works once: rotation is one conditional `UPDATE`, so exactly one of two parallel refreshes rotates, and
	 * the other falls through to the reuse check. Every "now" is the `Clock`, never SQL `now()`.
	 *
	 * 1. Read the session by the token's hash. 2. Refuse a revoked, idle, or over capped session (401), and a
	 * suspended user (403, no rotation). 3. Rotate. 4. A token that is no longer current goes to
	 * `answerPreviousToken`. Unknown, expired, revoked and reused all answer `INVALID_REFRESH_TOKEN`.
	 */
	async refresh(refreshToken: string): Promise<SessionTokens> {
		const now = this.clock.now()
		const hash = this.tokens.hashRefreshToken(refreshToken)
		const current = await this.db.session.findUnique({
			where: { refreshTokenHash: hash },
			select: FOR_REFRESH,
		})

		if (current) {
			this.assertUsable(current, now)

			const next = this.tokens.createRefreshToken()
			const expiresAt = this.expiryFor(current.createdAt, now)
			// Only a session that is still live and still holds this exact token is rotated.
			const rotated = await this.db.session.updateMany({
				where: {
					id: current.id,
					refreshTokenHash: hash,
					revokedAt: null,
					expiresAt: { gt: now },
				},
				data: {
					refreshTokenHash: next.hash,
					previousRefreshTokenHash: hash,
					rotatedAt: now,
					lastUsedAt: now,
					expiresAt,
				},
			})

			if (rotated.count === 1) {
				this.outcome('refresh_ok', current.userId)

				return this.issueTokens(
					current.userId,
					{ id: current.id, expiresAt, refreshToken: next.token },
					now,
				)
			}
		}

		return this.answerPreviousToken(hash, now)
	}

	/**
	 * Ends the session that holds this token, as its current or its previous one, so sign out and refresh are safe
	 * in either order. Always quiet: an unknown or already ended token changes nothing and is not an error (AC-10).
	 */
	async logout(refreshToken: string): Promise<void> {
		const now = this.clock.now()
		const hash = this.tokens.hashRefreshToken(refreshToken)
		const entries: AuditEntry[] = []
		// One row per session that was really ended (spec 0007 child 0001 AC-8). A token that ends nothing writes nothing.
		const ended = await this.db.$transaction(async tx => {
			entries.length = 0

			const rows = await tx.session.updateManyAndReturn({
				where: {
					OR: [{ refreshTokenHash: hash }, { previousRefreshTokenHash: hash }],
					revokedAt: null,
				},
				data: { revokedAt: now, revokedReason: SessionRevokeReason.LOGOUT },
				select: { id: true, userId: true },
			})

			for (const row of rows) entries.push(this.signOutEntry(row.id, row.userId, 'logout'))

			await this.audit.recordInTransaction(tx, entries)

			return rows
		})

		this.audit.announce(entries)
		this.outcome(ended.length > 0 ? 'logout_ok' : 'logout_nothing_to_end')
	}

	// Step 4: the token is not the current one. Inside the grace window it is a parallel or retried refresh and
	// gets a new access token only. Later it is a replay of a stolen or old token, and ends that session.
	private async answerPreviousToken(hash: string, now: Date): Promise<SessionTokens> {
		const session = await this.db.session.findFirst({
			where: { previousRefreshTokenHash: hash },
			select: FOR_REFRESH,
		})

		if (!session) {
			// Unknown, or two rotations old: nothing to revoke, and the answer matches every other refusal.
			this.outcome('refresh_unknown_token')

			throw this.invalidRefreshToken()
		}

		this.assertUsable(session, now)

		const graceMs = this.config.refreshReuseGraceSeconds * 1000

		if (session.rotatedAt && now.getTime() - session.rotatedAt.getTime() <= graceMs) {
			// No rotation, no new refresh token: the first answer of this pair already holds the current one.
			await this.db.session.updateMany({
				where: { id: session.id, revokedAt: null },
				data: { lastUsedAt: now },
			})
			this.outcome('refresh_grace', session.userId)

			return this.issueTokens(
				session.userId,
				{ id: session.id, expiresAt: session.expiresAt, refreshToken: null },
				now,
			)
		}

		// Only this session ends. The user's other sessions stay: one stolen cookie must not sign out every device.
		const entries: AuditEntry[] = []

		await this.db.$transaction(async tx => {
			entries.length = 0

			const ended = await tx.session.updateMany({
				where: { id: session.id, previousRefreshTokenHash: hash, revokedAt: null },
				data: { revokedAt: now, revokedReason: SessionRevokeReason.REUSE_DETECTED },
			})

			// The strongest signal that a token was stolen: it is on record (spec 0007 child 0001 AC-9).
			if (ended.count > 0)
				entries.push(this.signOutEntry(session.id, session.userId, 'reuse_detected'))

			await this.audit.recordInTransaction(tx, entries)
		})
		this.audit.announce(entries)
		this.logger.warn('Auth outcome', CONTEXT, {
			outcome: 'refresh_reuse_detected',
			userId: session.userId,
		})

		throw this.invalidRefreshToken()
	}

	// A revoked, idle, or over capped session is a 401. A suspended user is a 403 and is never rotated.
	private assertUsable(session: SessionForRefresh, now: Date): void {
		const capAt = session.createdAt.getTime() + this.config.sessionMaxDays * DAY_MS

		if (
			session.revokedAt !== null ||
			session.expiresAt.getTime() <= now.getTime() ||
			now.getTime() >= capAt
		) {
			this.outcome('refresh_session_ended', session.userId)

			throw this.invalidRefreshToken()
		}

		if (session.user.status === UserStatus.SUSPENDED) {
			this.outcome('refresh_suspended', session.userId)

			throw new AppException('ACCOUNT_SUSPENDED', 'This account is suspended.')
		}
	}

	// One message for every reason, so the answer leaks nothing about which token or session it was.
	private invalidRefreshToken() {
		return new AppException('INVALID_REFRESH_TOKEN', 'The session has ended. Sign in again.')
	}

	private outcome(outcome: string, userId?: string) {
		this.logger.info('Auth outcome', CONTEXT, { outcome, userId })
	}

	// A session that ended: the session is the entity, the user the actor.
	private signOutEntry(sessionId: string, userId: string, reason: string): AuditEntry {
		return {
			action: 'SIGN_OUT',
			entity: 'session',
			entityId: sessionId,
			newData: { userId, reason },
			actor: `user:${userId}`,
		}
	}
}
