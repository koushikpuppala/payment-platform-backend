import { createHash, randomBytes } from 'node:crypto'
import { Injectable } from '@nestjs/common'
import type { Prisma, UserTokenType } from '../../generated/prisma/client.js'

/**
 * The one time links of account recovery (spec 0007 child 0002 AC-13): an email verification token and a password
 * reset token. Only the SHA 256 hash is stored, a link works once, and a user has one live token of each type. Every
 * time is passed in from the `Clock`, never read here.
 */
@Injectable()
export class TokenLinkService {
	/**
	 * Voids the user's live token of this type and stores a new one, under a lock on the user row so two requests at
	 * the same moment leave exactly one live token (and never trip the unique index). Returns the plain token: it goes
	 * into the mail and nowhere else.
	 */
	async issue(
		tx: Prisma.TransactionClient,
		userId: string,
		type: UserTokenType,
		ttlMs: number,
		now: Date,
	): Promise<string> {
		await tx.$queryRaw`SELECT id FROM users WHERE id = ${userId}::uuid FOR NO KEY UPDATE`
		await this.voidLive(tx, userId, type, now)

		const token = randomBytes(32).toString('base64url')

		await tx.userToken.create({
			data: {
				userId,
				type,
				tokenHash: this.hash(token),
				expiresAt: new Date(now.getTime() + ttlMs),
				createdAt: now,
			},
		})

		return token
	}

	/**
	 * Uses a token once: one conditional update (unused, not expired, right type), and exactly one row must change.
	 * Returns the user id, or null for an unknown, used, expired or voided token (one answer for every reason).
	 */
	async consume(
		tx: Prisma.TransactionClient,
		token: string,
		type: UserTokenType,
		now: Date,
	): Promise<string | null> {
		const rows = await tx.userToken.updateManyAndReturn({
			where: { tokenHash: this.hash(token), type, usedAt: null, expiresAt: { gt: now } },
			data: { usedAt: now },
			select: { userId: true },
		})

		return rows.length === 1 ? (rows[0]?.userId ?? null) : null
	}

	/** Ends the live tokens of a type without using them (a newer token, a password change, a suspension). */
	async voidLive(
		tx: Prisma.TransactionClient,
		userId: string,
		type: UserTokenType,
		now: Date,
	): Promise<void> {
		await tx.userToken.updateMany({
			where: { userId, type, usedAt: null },
			data: { usedAt: now },
		})
	}

	private hash(token: string): string {
		return createHash('sha256').update(token).digest('hex')
	}
}
