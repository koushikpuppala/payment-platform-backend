import { Injectable } from '@nestjs/common'
import { Clock } from '../../common/clock/clock.js'
import { AppException } from '../../common/errors/appException.js'
import { PaginationService } from '../../common/service/pagination.service.js'
import { normaliseEmail } from '../../common/utils/normaliseEmail.js'
import { toOrderBy } from '../../common/utils/sort.js'
import { DatabaseService } from '../../database/database.service.js'
import { isUniqueViolation } from '../../database/databaseErrors.js'
import {
	type Prisma,
	SessionRevokeReason,
	UserStatus,
	UserTokenType,
} from '../../generated/prisma/client.js'
import type { Paginated } from '../../types/api.js'
import type { AuditEntry } from '../../types/audit.js'
import type { AuthContext } from '../../types/auth.js'
import { AuditLogService } from '../auditLog/auditLog.service.js'
import { PasswordService } from '../auth/password.service.js'
import { TokenLinkService } from '../auth/tokenLink.service.js'
import type {
	CreateUserDto,
	ManagedUserDto,
	ReplaceUserBranchesDto,
	UpdateUserStatusDto,
} from './dto/user.dto.js'
import type { QueryUserDto } from './dto/queryUser.dto.js'
import { toManagedUserDto } from './user.mapper.js'

const INCLUDE = { role: true, userBranches: true } as const

/**
 * Staff and admin accounts, created only here (spec 0006 child 0005). Public registration makes customers and
 * nothing else. A staff user always has at least one active branch, an admin has none (admins see every branch).
 * The password is hashed with the same Argon2id service as sign in, and is never returned, logged or audited.
 */
@Injectable()
export class UserService {
	constructor(
		private readonly db: DatabaseService,
		private readonly audit: AuditLogService,
		private readonly passwords: PasswordService,
		private readonly pagination: PaginationService,
		private readonly tokens: TokenLinkService,
		private readonly clock: Clock,
	) {}

	async create(dto: CreateUserDto): Promise<ManagedUserDto> {
		// Checked in the service, not with a validator, so the answer is 422 ROLE_NOT_ALLOWED and not 400.
		if (dto.role !== 'staff' && dto.role !== 'admin')
			throw new AppException(
				'ROLE_NOT_ALLOWED',
				'Only a staff or an admin account can be created here.',
			)

		this.checkBranchCount(dto.role, dto.branchIds)

		const email = normaliseEmail(dto.email)
		// Hashing takes tens of milliseconds, so it runs before the transaction opens.
		const passwordHash = await this.passwords.hash(dto.password)

		try {
			const user = await this.audit.recordChange(
				async tx => {
					const role = await tx.role.findUniqueOrThrow({ where: { name: dto.role } })

					await this.checkBranches(tx, dto.branchIds)

					return tx.user.create({
						data: {
							email,
							passwordHash,
							roleId: role.id,
							userBranches: { create: dto.branchIds.map(branchId => ({ branchId })) },
						},
						include: INCLUDE,
					})
				},
				created => ({
					action: 'CREATE',
					entity: 'user',
					entityId: created.id,
					// No email and no password: ids and the role are enough to trace who got access to what.
					newData: {
						role: created.role.name,
						branchIds: created.userBranches.map(l => l.branchId).sort(),
					},
				}),
			)

			return toManagedUserDto(user)
		} catch (error) {
			if (isUniqueViolation(error))
				throw new AppException('EMAIL_TAKEN', 'An account with this email already exists.')

			throw error
		}
	}

	async list(query: QueryUserDto): Promise<Paginated<ManagedUserDto>> {
		const window = this.pagination.resolve(query)
		const where: Prisma.UserWhereInput = {
			role: { name: query.role ?? { in: ['staff', 'admin'] } },
		}
		const [rows, total] = await this.db.$transaction([
			this.db.user.findMany({
				where,
				include: INCLUDE,
				orderBy: toOrderBy(query.sort, 'email'),
				skip: window.skip,
				take: window.take,
			}),
			this.db.user.count({ where }),
		])

		return this.pagination.build(rows.map(toManagedUserDto), total, window)
	}

	/**
	 * Suspends or reactivates a staff or admin user (spec 0007 child 0002 AC-9). Suspending ends every session and
	 * every live reset link. Reactivating clears the lock. An admin cannot change their own status, and the last active
	 * admin cannot be suspended. Setting the status a user already has changes and writes nothing.
	 */
	async setStatus(
		auth: AuthContext,
		id: string,
		dto: UpdateUserStatusDto,
	): Promise<ManagedUserDto> {
		const now = this.clock.now()
		const entries: AuditEntry[] = []

		const after = await this.db.$transaction(async tx => {
			entries.length = 0

			const before = await tx.user.findUnique({ where: { id }, include: INCLUDE })

			// Customers are not in the admin list, so their ids answer like a missing user.
			if (!before || before.role.name === 'customer')
				throw new AppException('NOT_FOUND', 'User not found.')

			if (id === auth.userId)
				throw new AppException('UNPROCESSABLE', 'You cannot change your own status.')

			if (before.status === dto.status) return before

			if (dto.status === UserStatus.SUSPENDED && before.role.name === 'admin') {
				// Lock every active admin first, so two admins suspending each other cannot both pass the check.
				await tx.$queryRaw`SELECT u.id FROM users u JOIN roles r ON r.id = u.role_id
					WHERE r.name = 'admin' AND u.status = 'active' FOR NO KEY UPDATE OF u`

				const others = await tx.user.count({
					where: { id: { not: id }, status: UserStatus.ACTIVE, role: { name: 'admin' } },
				})

				if (others === 0)
					throw new AppException('UNPROCESSABLE', 'The last active admin cannot be suspended.')
			}

			await tx.user.update({
				where: { id },
				data:
					dto.status === UserStatus.ACTIVE
						? { status: dto.status, failedLoginCount: 0, lockedUntil: null }
						: { status: dto.status },
			})

			if (dto.status === UserStatus.SUSPENDED) {
				await tx.session.updateMany({
					where: { userId: id, revokedAt: null },
					data: { revokedAt: now, revokedReason: SessionRevokeReason.ADMIN },
				})
				await this.tokens.voidLive(tx, id, UserTokenType.PASSWORD_RESET, now)
			}

			entries.push({
				action: 'USER_STATUS_CHANGE',
				entity: 'user',
				entityId: id,
				oldData: { status: before.status },
				newData: { status: dto.status },
			})
			await this.audit.recordInTransaction(tx, entries)

			return tx.user.findUniqueOrThrow({ where: { id }, include: INCLUDE })
		})

		this.audit.announce(entries)

		return toManagedUserDto(after)
	}

	/** Replaces a staff user's whole branch set in one transaction. Applies on their next request. */
	async replaceBranches(id: string, dto: ReplaceUserBranchesDto): Promise<ManagedUserDto> {
		const result = await this.audit.recordChange(
			async tx => {
				const before = await tx.user.findUnique({ where: { id }, include: INCLUDE })

				if (!before) throw new AppException('NOT_FOUND', 'User not found.')

				if (before.role.name !== 'staff')
					throw new AppException('UNPROCESSABLE', 'Only a staff user has a branch set.')

				this.checkBranchCount('staff', dto.branchIds)
				await this.checkBranches(tx, dto.branchIds)
				await tx.userBranch.deleteMany({ where: { userId: id } })
				await tx.userBranch.createMany({
					data: dto.branchIds.map(branchId => ({ userId: id, branchId })),
				})

				const after = await tx.user.findUniqueOrThrow({ where: { id }, include: INCLUDE })

				return { before, after }
			},
			({ before, after }) => ({
				action: 'UPDATE',
				entity: 'user',
				entityId: id,
				oldData: { branchIds: before.userBranches.map(l => l.branchId).sort() },
				newData: { branchIds: after.userBranches.map(l => l.branchId).sort() },
			}),
		)

		return toManagedUserDto(result.after)
	}

	// Staff need at least one branch, an admin has none.
	private checkBranchCount(role: string, branchIds: string[]): void {
		if (role === 'staff' && branchIds.length === 0)
			throw new AppException('UNPROCESSABLE', 'A staff user needs at least one branch.')

		if (role === 'admin' && branchIds.length > 0)
			throw new AppException('UNPROCESSABLE', 'An admin sees every branch and takes no branch ids.')
	}

	// Every branch must exist (404) and be active (409).
	private async checkBranches(tx: Prisma.TransactionClient, branchIds: string[]): Promise<void> {
		if (branchIds.length === 0) return

		const found = await tx.branch.findMany({ where: { id: { in: branchIds } } })

		if (found.length !== new Set(branchIds).size)
			throw new AppException('BRANCH_NOT_FOUND', 'One of the branches does not exist.')

		if (found.some(branch => !branch.active))
			throw new AppException('BRANCH_INACTIVE', 'One of the branches is not active.')
	}
}
