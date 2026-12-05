# Review, master, 2026-12-04 (pass 2)

**Reviewed by**: Opus 5.5 (claude-opus-5-5), fresh eyes second pass (author on a different model, not stated)
**Scope**: 41 files (9 tracked, 32 untracked; the docs/scope ticks are out of scope), uncommitted. Focus: migration `20261204160000_refund_integrity`, the helper, the new tests, and a re read of the first 34 files
**Verdict**: Approve with nits

## Summary
This pass covers the `refund_integrity` follow up: `refunds.allocation_id` with a nullable composite key to allocations, a link CHECK, a refund counter CHECK on attempts, two plpgsql triggers, a helper that sums reversals per `allocation_id` and has two rules that start from refunds, the `FOR NO KEY UPDATE` lock doctrine, and a Prisma `connect` smoke test. **The first review's Major is closed.** I replayed its exact scenario and four variants on a scratch database migrated from these files. The database refused every one, each with the right constraint name. I also raced both triggers across two sessions and found no window. `pnpm typecheck` and `pnpm check` are clean, `pnpm test:e2e` passes 154 of 154, and `pnpm db:drift` against a fresh empty shadow database reports an empty migration. The findings below are minor. One is a spec gap that the new "status is final" trigger makes harder to recover from. The other two are a convention miss in the model comments and a fault injection test that can leave `app_test` without a CHECK for good.

## First review follow up

**Major (refund reverses an allocation that does not exist): closed.** I ran these probes on a scratch database (`review_probe_scratch`, dropped afterwards) built from all eight migrations. The setup was invoice A, fully allocated by A1, plus A2 as a duplicate payment that is all excess:

| Probe | Result |
|---|---|
| The original repro: a 4000 `customer_request` refund on A2, `allocation_id` null | 23514 `refunds_allocation_link_check` |
| The same refund naming A1's allocation | 23503 `refunds_allocation_id_payment_id_invoice_id_fkey` |
| The same refund with reason `other`, shaped as an excess split | 23514 `refunds_excess_reason_check` |
| A refund naming a random `allocation_id` | 23503, the same key |
| An excess refund naming its payment's allocation | 23514 `refunds_allocation_link_check` |
| Setting `allocation_id` to null on a failed refund (a careless "undo") | 23514 `refunds_allocation_link_check` |

MATCH SIMPLE is safe here. `payment_id` and `invoice_id` are `NOT NULL` on `refunds`, so the key can be skipped only when `allocation_id` is null. The link CHECK allows that only when `allocation_reversed_minor = 0`. Combined with `refunds_excess_reason_check` and `refunds_one_part_only_check`, a `customer_request` or `other` refund must name an allocation of its own payment and invoice. A payment that never allocated therefore cannot produce a credit note. The helper's new `refunds.allocation` rule and the per `allocation_id` sum give a second line of defence, and the fault injection test proves it.

**Minors from pass 1:**
- Credit note on a non succeeded refund: closed by the two triggers (analysis below).
- Lock order uses `FOR UPDATE`: closed. `AGENTS.md`, `prisma/AGENTS.md` and the spec now say `FOR NO KEY UPDATE`, add the key column rule and the provider id exception, and say the webhook stores its event first.
- No Prisma `connect` test: closed (`test/dataModel.e2e-spec.ts:1992`).
- Refund on a failed attempt: the counter half is closed by `payment_attempts_refunded_needs_succeeded_check`. A refund row on a failed attempt is still accepted, but the helper flags it (`payment_attempts.refunded_minor`) unless the refund is also `failed`, and then it holds nothing. That is acceptable.
- **Known and deferred by the author, not re reported:** single row invoice status CHECKs (void with allocation, recompute rule), tying a webhook event's gateway and `refund_id` to its attempt and payment, and the six nits.

## Trigger analysis (no finding, recorded for the next reader)
- **Race: credit note insert vs pending→succeeded.** Session A updated a refund from pending to succeeded and did not commit. Session B inserted a credit note for it. B did not wait (`FOR KEY SHARE` and `FOR NO KEY UPDATE` are compatible). It read the committed `pending` and was refused with `credit_notes_refund_succeeded_check`. That is the safe direction. The real service updates the status and inserts the note in the same transaction, so it sees its own update.
- **Race: pending→failed vs pending→succeeded.** Session A set the refund to succeeded and did not commit. Session B's update to `failed` blocked on the row lock. After A committed, B's BEFORE trigger saw `OLD.status = 'succeeded'` (Postgres re fetches the row for the trigger after the wait) and refused with `refunds_status_final_check`. The final status was `succeeded`.
- **Other paths:** `INSERT ... ON CONFLICT DO UPDATE SET status` on a failed refund is refused, because the UPDATE trigger fires. Updating `completed_at` or `provider_refund_id`, or writing the same status again, on a refund under an uncommitted credit note neither blocks nor fails.
- **TRUNCATE:** row triggers do not fire, and `refunds` cannot be truncated alone because of the FKs. `test/resetDatabase.ts` truncates every table with `CASCADE`, so the reset is unaffected.
- **Lock strength:** `UPDATE allocations SET reversed_minor = ...` under another session's `FOR KEY SHARE` did not wait. The new unique index `(id, payment_id, invoice_id)` covers only columns that are never updated. I checked every non partial unique index. No status or counter column is part of one, and `refunds.allocation_reversed_minor` is set once (the spec forbids zeroing it on failure).
- **Backfill (c):** exact, because `(payment_id, invoice_id)` is unique on allocations. It runs before the FK and the CHECKs, and fails on purpose if there are orphans. Production holds no rows yet, so it is a no op.
- **Helper SQL:** I found no blind spot. The per invoice rules, the per `allocation_id` rule and the two rules that start from refunds together cover a note on the wrong refund, a missing note, an orphan reversal and a reversal counted on the wrong allocation. The FK makes that last case impossible anyway. Using `IN` in the helper's query is fine. The `=`/`OR` rule applies only to index predicates.

## Minor

### 🟡 A refund that is marked `failed` and later succeeds at the gateway cannot be recorded, and the spec gives no path for it, `prisma/migrations/20261204160000_refund_integrity/migration.sql:55` and `docs/specs/0002-payment-data-model/index.md:127`
**Problem**: `refunds_status_final` makes `failed` as final as `succeeded`. Spec line 127 documents only one direction: a provider reversing a succeeded refund is stored with outcome `failed` and flagged. It says nothing about failed→succeeded. Yet for attempts the spec says outright that "a late success after we marked it failed is real money".
**Concrete scenario**: In row 21 the refund API call to Razorpay returns a 5xx or a malformed error after the refund was actually created, and the service classifies it as `failed`. Step 3 of the lifecycle undoes the reservation: `payment_attempts.refunded_minor`, `payments.refunded_minor` and `allocations.reversed_minor` drop back. The `refund.processed` webhook then arrives. The handler cannot set `succeeded` (23514), so the credit note and the invoice move never happen. The released reservation lets an admin refund the same money a second time, and every CHECK accepts it. The customer is paid twice, and the ledger shows one refund.
**Why it matters**: The trigger is correct as a guard, but now that it exists, a misclassified failure cannot be recovered in the database. The only safety is a rule that row 21 does not have yet.
**Suggested fix**: No schema change is needed. Add one line to the spec's refund arrows and lifecycle: mark `failed` only on a definitive provider failure (anything ambiguous stays `pending` for the sweep, as step 4 already says for stuck refunds), and a success event for a `failed` refund is stored with outcome `failed` and flagged for manual review, the same as a reversal. Row 21 then has to test that path.

### 🟡 The model files do not list the new CHECKs, key and triggers, `prisma/schema/refund.prisma:8`, `prisma/schema/paymentAttempt.prisma:7`, `prisma/schema/creditNote.prisma:6`, `prisma/schema/allocation.prisma:4`
**Problem**: `prisma/AGENTS.md` (SQL Prisma cannot express) says that "a comment at the top of the model file" states which CHECKs the table has. `refund.prisma` still lists only the six original CHECKs. It does not mention `refunds_allocation_link_check`, the `(allocationId, paymentId, invoiceId)` key in its "Keys" paragraph, or the `refunds_status_final` trigger. `paymentAttempt.prisma` does not mention `payment_attempts_refunded_needs_succeeded_check`. `creditNote.prisma` does not mention `credit_notes_refund_succeeded`. `allocation.prisma` does not mention that refunds now point at it.
**Why it matters**: Triggers and CHECKs are invisible to Prisma and to `pnpm db:drift`. The model file is where the next author (rows 9, 19, 21) looks before writing a migration, and the comment now says the table has fewer rules than it has. Someone who trusts it could drop or contradict a trigger. A behaviour test would fail, but only after the migration has been written and applied.
**Suggested fix**: Add the new CHECK to each "CHECKs" line, the allocation key to the refund "Keys" paragraph, and a "Trigger:" line to `refund.prisma` and `creditNote.prisma`, each naming the `refund_integrity` migration.

### 🟡 The fault injection test can strip a CHECK from `app_test` for good, `test/dataModel.e2e-spec.ts:1983`
**Problem**: The test drops `refunds_allocation_link_check` on the shared `app_test` database and re adds it in `finally`. If `createRefund` throws (a future builder change, a new constraint, a changed default), `orphan` stays `''`. `DELETE FROM refunds WHERE id = ''` then raises 22P02 (invalid uuid). The `ALTER TABLE ... ADD CONSTRAINT` on the next line never runs.
**Why it matters**: `app_test` persists between runs, and `globalSetup` only runs `prisma migrate deploy`, which sees nothing pending and does not restore the constraint. Every later local run then reports a phantom failure in "rejects refunds: reversing allocation with no allocation named" until someone drops `app_test` by hand. CI is unaffected, because it starts from an empty database.
**Suggested fix**: Delete only `if (orphan)`, and put the `ADD CONSTRAINT` in its own `finally` (or a `try`/`finally` nested inside), so it always runs. You could also have `resetDatabase` or the catalog test assert that the expected CHECKs exist, because "covers every CHECK" only checks one direction (database → list).

## Nits
- ⚪ `prisma/migrations/20261204160000_refund_integrity/migration.sql:39`: the BEFORE trigger runs before NOT NULL and FK checks. A credit note with a nonexistent or null `refund_id` is therefore reported as 23514 `credit_notes_refund_succeeded_check` (probe: "refund <NULL>"), not 23503 or 23502. A row 21 error mapper keyed on the constraint name would report "refund not succeeded" for what is really a wrong id. `IF NOT FOUND THEN RETURN NEW; END IF;` before the status test lets the real constraint report.
- ⚪ `test/helpers/assertCountersConsistent.ts:91`: only the "missing note" half of `refunds.credit_note` has a drift case. The "a note under a refund that must have none" half is untested. It now needs the trigger disabled (fault injection, like the allocation case) to reach.
- ⚪ `test/dataModel.e2e-spec.ts:1992`: spec build step 11 asked the spike to confirm that `disconnect` on `Refund.allocation` does not null the shared `paymentId`/`invoiceId`. The smoke test covers `connect` only. No service should disconnect a refund's allocation, so a one line comment saying so is enough.

## Strengths
- The fix uses the schema's own technique: a nullable composite key plus a CHECK that makes the null mean "excess refund only". The migration is ordered exactly as the spec's build step (key, column, backfill, FK, CHECKs, triggers), and its comments explain why status stays out of every key (lock strength). That reasoning is correct and matches what the probes showed.
- The two triggers are minimal and race free under READ COMMITTED. `refunds_status_final` is `BEFORE UPDATE OF status` and allows writing the same status again, so ordinary updates such as `completed_at` and `provider_refund_id` are untouched.
- The tests keep policing themselves: the `pg_trigger` catalog test (with `tgenabled`), the four rejected transitions, the trigger on `UPDATE OF refund_id`, the two new CHECKs in `rowChecks`, the helper proven against an orphan reversal by fault injection, and a full Prisma `connect` chain that ends in `assertCountersConsistent`.

## Test coverage
TESTS = configured (Vitest). `pnpm test:e2e`: 154/154 pass (up from 136). `pnpm typecheck` and `pnpm check` are clean. `pnpm db:drift` against a fresh empty shadow database reports an empty migration. Every AC-13 clause has a named constraint or trigger test, plus the catalog check and the Prisma smoke test, and AC-12 now has the missing credit note drift case. Gaps:
- One branch of the helper is unproven (nit above).
- The fault injection test is fragile (minor above).
- Concurrency (lock order, trigger races) is still untested in the suite. I verified it by hand here. It belongs with rows 9 and 21, which own the transactions.
