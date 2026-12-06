import type { INestApplication } from '@nestjs/common'
import { nanoid } from 'nanoid'
import request from 'supertest'
import { TokenService } from '../../src/common/auth/token.service.js'
import { Clock } from '../../src/common/clock/clock.js'
import { DatabaseService } from '../../src/database/database.service.js'
import { seedReferenceData } from '../../src/database/seedReferenceData.js'
import type { UserStatus } from '../../src/generated/prisma/client.js'
import { PasswordService } from '../../src/modules/auth/password.service.js'
import { SessionService } from '../../src/modules/auth/session.service.js'

export type TestRole = 'customer' | 'staff' | 'admin'

export type TestSession = {
	userId: string
	sessionId: string
	email: string
	accessToken: string
	refreshToken: string
}

type Options = {
	role?: TestRole
	status?: UserStatus
	email?: string
	/** A real password, hashed with Argon2id. Left out, the user cannot sign in over HTTP (the hash is a placeholder). */
	password?: string
	name?: string
}

/**
 * Creates a user and a session straight through the services, never over HTTP, so a test never meets the sign in
 * rate limit or the cost of a register call. Returns a working access token and the refresh token.
 * Call it after `resetDatabase`.
 */
export const createSession = async (
	app: INestApplication,
	options: Options = {},
): Promise<TestSession> => {
	const {
		role = 'admin',
		status,
		email = `${nanoid(10).toLowerCase()}@example.test`,
		password,
		name,
	} = options
	const db = app.get(DatabaseService)
	const clock = app.get(Clock)
	const now = clock.now()

	await seedReferenceData(db)

	const roleRow = await db.role.findUniqueOrThrow({ where: { name: role } })
	const passwordHash = password
		? await new PasswordService().hash(password)
		: 'placeholder-not-a-hash'
	const user = await db.user.create({
		data: {
			email,
			passwordHash,
			roleId: roleRow.id,
			status,
			createdAt: now,
			customer:
				role === 'customer'
					? { create: { name: name ?? 'Test Customer', createdAt: now } }
					: undefined,
		},
	})
	const session = await app
		.get(SessionService)
		.create(db, user.id, { clientIp: '127.0.0.1', userAgent: 'e2e-test', trusted: true }, now)
	const access = await app.get(TokenService).signAccessToken(user.id, session.id)

	return {
		userId: user.id,
		sessionId: session.id,
		email,
		accessToken: access.token,
		refreshToken: session.refreshToken,
	}
}

/** supertest calls that all carry the bearer token: `withBearer(app, token).get('/api/v1/auth/me')`. */
export const withBearer = (app: INestApplication, accessToken: string) => {
	const server = app.getHttpServer()
	const header = `Bearer ${accessToken}`

	return {
		get: (url: string) => request(server).get(url).set('Authorization', header),
		post: (url: string) => request(server).post(url).set('Authorization', header),
		patch: (url: string) => request(server).patch(url).set('Authorization', header),
		put: (url: string) => request(server).put(url).set('Authorization', header),
		delete: (url: string) => request(server).delete(url).set('Authorization', header),
		// A browser preflight never carries the bearer, and CORS answers it before any guard.
		options: (url: string) => request(server).options(url),
	}
}
