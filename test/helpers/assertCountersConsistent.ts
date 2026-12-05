import type { DatabaseService } from '../../src/database/database.service.js'

type CounterDrift = {
	counter: string
	rowId: string
	stored: string
	expected: string
}

/**
 * Recomputes every stored money counter from the rows it summarises and returns each one that differs (spec 0002,
 * "How the counters work"). An empty list means every counter is correct. One query per rule, written the same way
 * as the formula table in the spec so the two are easy to compare:
 *
 *   invoices.allocated_minor       = sum of allocations.amount_minor - sum of succeeded refunds.allocation_reversed_minor
 *   invoices.credited_minor        = sum of succeeded refunds.allocation_reversed_minor (and of credit_notes.amount_minor)
 *   allocations.reversed_minor     = sum of pending and succeeded refunds.allocation_reversed_minor, per refunds.allocation_id
 *   payments.collected_minor       = sum of succeeded attempts.amount_minor
 *   payments.refunded_minor        = sum of pending and succeeded refunds.amount_minor, per payment
 *   payment_attempts.refunded_minor = the same, per attempt
 *   payments.excess_minor          = collected - sum of allocations.amount_minor - sum of pending and succeeded refunds.excess_portion_minor
 *
 * Two more rules start from refunds, because a rule that starts from allocations or invoices cannot see a refund that
 * has no row behind it (the hole found in review):
 *   refunds.credit_note            = a succeeded refund that reversed allocation has exactly one credit note, any other refund has none
 *   refunds.allocation             = a pending or succeeded refund that reversed allocation names an allocation (the database refuses this
 *                                    already, so the rule is a second line of defence for data written around a constraint)
 */
export const findCounterDrift = async (db: DatabaseService): Promise<CounterDrift[]> =>
	db.$queryRaw<CounterDrift[]>`
		SELECT 'invoices.allocated_minor' AS counter, i.id::text AS "rowId", i.allocated_minor::text AS stored,
			(COALESCE(a.total, 0) - COALESCE(r.reversed, 0))::text AS expected
		FROM invoices i
		LEFT JOIN (SELECT invoice_id, SUM(amount_minor) AS total FROM allocations GROUP BY invoice_id) a ON a.invoice_id = i.id
		LEFT JOIN (SELECT invoice_id, SUM(allocation_reversed_minor) AS reversed FROM refunds
			WHERE status = 'succeeded' GROUP BY invoice_id) r ON r.invoice_id = i.id
		WHERE i.allocated_minor <> COALESCE(a.total, 0) - COALESCE(r.reversed, 0)

		UNION ALL
		SELECT 'invoices.credited_minor (refunds)', i.id::text, i.credited_minor::text, COALESCE(r.reversed, 0)::text
		FROM invoices i
		LEFT JOIN (SELECT invoice_id, SUM(allocation_reversed_minor) AS reversed FROM refunds
			WHERE status = 'succeeded' GROUP BY invoice_id) r ON r.invoice_id = i.id
		WHERE i.credited_minor <> COALESCE(r.reversed, 0)

		UNION ALL
		SELECT 'invoices.credited_minor (credit notes)', i.id::text, i.credited_minor::text, COALESCE(c.total, 0)::text
		FROM invoices i
		LEFT JOIN (SELECT invoice_id, SUM(amount_minor) AS total FROM credit_notes GROUP BY invoice_id) c ON c.invoice_id = i.id
		WHERE i.credited_minor <> COALESCE(c.total, 0)

		UNION ALL
		SELECT 'allocations.reversed_minor', a.id::text, a.reversed_minor::text, COALESCE(r.reversed, 0)::text
		FROM allocations a
		LEFT JOIN (SELECT allocation_id, SUM(allocation_reversed_minor) AS reversed FROM refunds
			WHERE status IN ('pending', 'succeeded') AND allocation_id IS NOT NULL GROUP BY allocation_id) r
			ON r.allocation_id = a.id
		WHERE a.reversed_minor <> COALESCE(r.reversed, 0)

		UNION ALL
		SELECT 'payments.collected_minor', p.id::text, p.collected_minor::text, COALESCE(s.total, 0)::text
		FROM payments p
		LEFT JOIN (SELECT payment_id, SUM(amount_minor) AS total FROM payment_attempts
			WHERE status = 'succeeded' GROUP BY payment_id) s ON s.payment_id = p.id
		WHERE p.collected_minor <> COALESCE(s.total, 0)

		UNION ALL
		SELECT 'payments.refunded_minor', p.id::text, p.refunded_minor::text, COALESCE(r.total, 0)::text
		FROM payments p
		LEFT JOIN (SELECT payment_id, SUM(amount_minor) AS total FROM refunds
			WHERE status IN ('pending', 'succeeded') GROUP BY payment_id) r ON r.payment_id = p.id
		WHERE p.refunded_minor <> COALESCE(r.total, 0)

		UNION ALL
		SELECT 'payment_attempts.refunded_minor', t.id::text, t.refunded_minor::text, COALESCE(r.total, 0)::text
		FROM payment_attempts t
		LEFT JOIN (SELECT attempt_id, SUM(amount_minor) AS total FROM refunds
			WHERE status IN ('pending', 'succeeded') GROUP BY attempt_id) r ON r.attempt_id = t.id
		WHERE t.refunded_minor <> COALESCE(r.total, 0)

		UNION ALL
		SELECT 'payments.excess_minor', p.id::text, p.excess_minor::text,
			(p.collected_minor - COALESCE(a.total, 0) - COALESCE(r.excess, 0))::text
		FROM payments p
		LEFT JOIN (SELECT payment_id, SUM(amount_minor) AS total FROM allocations GROUP BY payment_id) a ON a.payment_id = p.id
		LEFT JOIN (SELECT payment_id, SUM(excess_portion_minor) AS excess FROM refunds
			WHERE status IN ('pending', 'succeeded') GROUP BY payment_id) r ON r.payment_id = p.id
		WHERE p.excess_minor <> p.collected_minor - COALESCE(a.total, 0) - COALESCE(r.excess, 0)

		UNION ALL
		SELECT 'refunds.credit_note', r.id::text, COALESCE(n.count, 0)::text,
			CASE WHEN r.status = 'succeeded' AND r.allocation_reversed_minor > 0 THEN '1' ELSE '0' END
		FROM refunds r
		LEFT JOIN (SELECT refund_id, COUNT(*) AS count FROM credit_notes GROUP BY refund_id) n ON n.refund_id = r.id
		WHERE COALESCE(n.count, 0) <> CASE WHEN r.status = 'succeeded' AND r.allocation_reversed_minor > 0 THEN 1 ELSE 0 END

		UNION ALL
		SELECT 'refunds.allocation', r.id::text, COALESCE(r.allocation_id::text, 'none'), 'an allocation'
		FROM refunds r
		WHERE r.status IN ('pending', 'succeeded') AND r.allocation_reversed_minor > 0 AND r.allocation_id IS NULL

		ORDER BY 1, 2`

/** Fails the test, naming every counter that does not equal its formula. Rows 9, 19 and 21 call it in their own tests. */
export const assertCountersConsistent = async (db: DatabaseService): Promise<void> => {
	const drift = await findCounterDrift(db)

	if (drift.length === 0) return

	const lines = drift.map(
		({ counter, rowId, stored, expected }) =>
			`  ${counter} on ${rowId}: stored ${stored}, expected ${expected}`,
	)

	throw new Error(`${drift.length} counter(s) differ from their source rows:\n${lines.join('\n')}`)
}
