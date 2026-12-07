import { Injectable } from '@nestjs/common'
import { DatabaseService } from '../../database/database.service.js'
import type { Prisma } from '../../generated/prisma/client.js'
import type { AuthContext, ScopeFilter } from '../../types/auth.js'

// A filter no row can match: for a caller who may see nothing.
const NOTHING: ScopeFilter = { id: { in: [] } }

/**
 * Which invoice and payment rows a caller may see (spec 0006, the row scope rule; child 0004, AC-4). A customer sees
 * the rows of their own customer, staff see the rows of the branches they are assigned to, and an admin sees all. A
 * row outside the scope answers 404, exactly like a missing id, so existence never leaks. The scope comes from the
 * signed in user, never from a path or a query. This is separate from the permission, which says what a role may
 * do at all.
 */
@Injectable()
export class AccessScopeService {
	constructor(private readonly db: DatabaseService) {}

	/** The `where` part that limits an invoice query to what the caller may see. */
	async invoiceWhere(auth: AuthContext): Promise<Prisma.InvoiceWhereInput> {
		return this.scope(auth)
	}

	/** The `where` part that limits a payment query to what the caller may see. */
	async paymentWhere(auth: AuthContext): Promise<Prisma.PaymentWhereInput> {
		return this.scope(auth)
	}

	/** The `where` part that limits an installation job query to what the caller may see (staff: their branches). */
	async jobWhere(auth: AuthContext): Promise<Prisma.InstallationJobWhereInput> {
		return this.scope(auth)
	}

	/** Whether the caller may work in this branch: admin any, staff their own branches, nobody else. */
	async canUseBranch(auth: AuthContext, branchId: string): Promise<boolean> {
		if (auth.role === 'admin') return true

		if (auth.role !== 'staff') return false

		return (await this.db.userBranch.count({ where: { userId: auth.userId, branchId } })) > 0
	}

	private async scope(auth: AuthContext): Promise<ScopeFilter> {
		if (auth.role === 'admin') return {}

		if (auth.role === 'staff') {
			const rows = await this.db.userBranch.findMany({
				where: { userId: auth.userId },
				select: { branchId: true },
			})

			return rows.length === 0 ? NOTHING : { branchId: { in: rows.map(row => row.branchId) } }
		}

		const customer = await this.db.customer.findUnique({
			where: { userId: auth.userId },
			select: { id: true },
		})

		return customer ? { customerId: customer.id } : NOTHING
	}
}
