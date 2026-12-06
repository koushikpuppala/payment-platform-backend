import type { Role, User, UserBranch } from '../generated/prisma/client.js'

/** A user row with the rows the admin answer needs. */
export type UserWithRelations = User & { role: Role; userBranches: UserBranch[] }
