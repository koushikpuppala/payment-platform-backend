import type { Branch } from '../../generated/prisma/client.js'
import type { BranchDto } from './dto/branch.dto.js'

/** Row to answer shape, field by field. */
export const toBranchDto = (row: Branch): BranchDto => ({
	id: row.id,
	code: row.code,
	name: row.name,
	active: row.active,
	createdAt: row.createdAt.toISOString(),
})
