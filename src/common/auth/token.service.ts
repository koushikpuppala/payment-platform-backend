import { createHash, randomBytes } from 'node:crypto'
import { Injectable } from '@nestjs/common'
import { JwtService } from '@nestjs/jwt'
import { Clock } from '../clock/clock.js'
import { Configuration } from '../../config/configuration.js'
import type { AccessTokenClaims, IssuedAccessToken, IssuedRefreshToken } from '../../types/auth.js'

const ALGORITHM = 'HS256'

const isClaims = (value: unknown): value is AccessTokenClaims => {
	if (typeof value !== 'object' || value === null) return false

	const claims = value as Record<string, unknown>

	return (
		typeof claims.sub === 'string' &&
		typeof claims.sid === 'string' &&
		typeof claims.iat === 'number' &&
		typeof claims.exp === 'number'
	)
}

/**
 * Access tokens (signed JWTs) and refresh tokens (random strings). Spec 0005 AC-6.
 * `iat` and `exp` are written here from the `Clock`, not by the JWT library, and checking uses the same clock,
 * so a test can move time without waiting.
 */
@Injectable()
export class TokenService {
	constructor(
		private readonly jwt: JwtService,
		private readonly config: Configuration,
		private readonly clock: Clock,
	) {}

	/** A 15 minute (ACCESS_TOKEN_TTL_SECONDS) token with the claims `sub`, `sid`, `iat` and `exp` only. */
	async signAccessToken(userId: string, sessionId: string): Promise<IssuedAccessToken> {
		const iat = this.nowSeconds()
		const exp = iat + this.config.accessTokenTtlSeconds
		const claims: AccessTokenClaims = { sub: userId, sid: sessionId, iat, exp }

		const token = await this.jwt.signAsync(claims, {
			secret: this.config.jwtAccessSecret,
			algorithm: ALGORITHM,
		})

		return { token, expiresIn: exp - iat }
	}

	/**
	 * The claims of a valid token, or null for anything else: a wrong signature, another algorithm (including
	 * `none`), an expired time, or claims of the wrong shape. The caller answers 401, so the reason is not needed.
	 */
	async verifyAccessToken(token: string): Promise<AccessTokenClaims | null> {
		try {
			const claims: unknown = await this.jwt.verifyAsync(token, {
				secret: this.config.jwtAccessSecret,
				algorithms: [ALGORITHM],
				clockTimestamp: this.nowSeconds(),
			})

			return isClaims(claims) ? claims : null
		} catch {
			return null
		}
	}

	/** 32 random bytes, base64url encoded, with the SHA 256 hash that the database keeps. */
	createRefreshToken(): IssuedRefreshToken {
		const token = randomBytes(32).toString('base64url')

		return { token, hash: this.hashRefreshToken(token) }
	}

	hashRefreshToken(token: string): string {
		return createHash('sha256').update(token).digest('hex')
	}

	private nowSeconds(): number {
		return Math.floor(this.clock.now().getTime() / 1000)
	}
}
