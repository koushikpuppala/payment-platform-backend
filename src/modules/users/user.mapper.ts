import type { UserWithRelations } from '../../types/user.js'
import type { ManagedUserDto } from './dto/user.dto.js'

/** Row to answer shape, field by field. The password hash never leaves the service. */
export const toManagedUserDto = (row: UserWithRelations): ManagedUserDto => ({
	id: row.id,
	email: row.email,
	role: row.role.name,
	status: row.status,
	branchIds: row.userBranches.map(link => link.branchId).sort(),
	createdAt: row.createdAt.toISOString(),
})
