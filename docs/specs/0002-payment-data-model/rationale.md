# 0002. Payment data model: rationale

The build spec is [index.md](index.md). This file holds the reasoning and options, which a build does not need.

## Context

> ⚠️ Premise note: This design stores several totals (`allocated_minor`, `credited_minor`, `collected_minor`, `excess_minor`, `refunded_minor`) that could be computed from other rows. Stored derived values go stale, and normally the answer is to compute them. Here they are kept on purpose, because they are the only way to make PostgreSQL itself refuse an over allocation or an over refund (a CHECK cannot sum other rows). The price is a rule for every writer: change a counter only inside the transaction that holds the invoice row lock, and prove it in a test that compares each counter to its source rows. Separately, credit notes were not in your scope list and cost extra work in a two day budget (see Rationale).

Row 3 of the scope asks for every table the platform needs, with constraints that prove the money rules: one allocation per payment and invoice pair, event and idempotency uniqueness, and no allocation beyond the amount due. The tables come first because rows 6 to 22 all build services on them, and a wrong relationship found in Slice 3 would mean rewriting code and migrations from Slice 1.

**Compliance.** Payments put PCI DSS in play in principle. The design keeps card data out of the system (hosted gateway checkout), so the tables hold provider references, statuses and amounts only. Audit logging of money and access changes is not negotiable (spec 0001 rule 11 and row 13).

**What exists.** Spec 0001 settled the technical rules: uuid v7 ids, `timestamptz(3)`, `bigint` money with an INR and USD allow list, a unique `(provider, dedupe_key)` for webhooks, a partial unique index for one unfinished payment per invoice, an idempotency key kept 24 hours, an outbox owned in Prisma, and a lock on the invoice row before any allocation. The repo has Prisma 7 with split schema files, one example model (`AuditLog`), a test database that is truncated between tests, and no roles, users or money tables yet.

**Forces.** Two days in total, with Tracer Bullet delivery. The scope names the entities but not how they link, and spec 0001 says an over allocation "cannot be a CHECK constraint", while the scope says a constraint test must prove it. Prisma cannot express CHECK constraints, partial unique indexes or some composite key shapes in its schema language, so those need hand written SQL in migrations. Money must be exact, a webhook can arrive twice or late, and two attempts for one payment can both succeed.

## Options considered

### Option 1: Full normalised model, database enforced invariants, four migrations by domain

All 22 tables at once, split into identity, billing, payments and operations migrations. Rules that can be made into constraints are made into constraints: counter CHECKs, composite foreign keys, partial unique indexes. Services still lock rows.

**Pros**:
- Every rule in the scope's "Done when" is proved by the database, not by service code.
- Later rows never change tables, only add services.
- Each migration applies and verifies on its own, which helps a two day review.

**Cons**:
- Large first change and a lot of hand written SQL.
- Stored counters can drift if a service forgets one.

### Option 2: Same tables, rules enforced only by services and row locks

The model of Option 1 without counters, composite keys and CHECKs. The amount due is a sum read under the invoice lock (what spec 0001 says today).

**Pros**:
- Less SQL, no stored derived values, nothing for Prisma to drift on.
- Quickest schema.

**Cons**:
- Only application code stops an over allocation, so a constraint test cannot prove the rule and the row 3 "Done when" is not met.
- A bug, a script or a manual fix can write an impossible state with no error.

### Option 3: Slice 1 tables now, the rest per slice

Create users, customers, invoices, payments, attempts and events now. Add the other tables as each slice needs them.

**Pros**:
- Fastest start, and it matches Tracer Bullet most literally.
- Smaller review per change.

**Cons**:
- Row 3 would stay half done, and its entity list is the contract for the other rows.
- Relationships between early and late tables (refunds to attempts, allocations to payments) get decided under time pressure, and a wrong guess costs a migration that edits a used table.

### Option 4: Append only ledger (double entry journal)

Money is a stream of signed ledger entries. Balances are sums over entries, with no counters.

**Pros**:
- The strongest accounting model, with a complete history by design.
- No counter drift.

**Cons**:
- Much more design and code (accounts, entries, balancing rules), well beyond two days.
- Over allocation is still a cross row sum, so it still needs a lock or a trigger, with no simpler enforcement.

## Decision

Option 1. The summary of choices behind it:

| Decision | Pick | Why in one line | Runner up |
|---|---|---|---|
| Delivery | all tables, four migrations | row 3 is the contract for every later row | slice 1 tables only |
| User role | `users.role_id` | three fixed roles, no join per request | `user_roles` table |
| Customer link | `customers.user_id` unique and required | registration creates both, ownership check is one comparison | nullable, claimed later |
| Billing country | `customers.billing_country` plus verified timestamp | the frontend cannot set it, routing reads one column | country on the invoice |
| Payment target | `payments.invoice_id` | matches checkout and the partial unique index | allocations only |
| Amount policy | full remaining balance, set by the backend | removes amount tampering, no partial status | optional amount |
| Over allocation | counters with CHECK | the database refuses it | sum on read with lock only |
| Status storage | Postgres enums | database rejects unknown values, client is typed | text with CHECK |
| Events | one table, webhook inbox is the history | fewest tables, provider time helps ordering | inbox plus status history |
| Idempotency | separate table with expiry | refunds need it too, 24 hour cleanup is a plain delete | columns on payments |
| Payment status | pending, paid, failed, cancelled | excess is a column, so a paid payment can also need review | add `requires_review` |
| Refund effect | credit notes with two invoice counters | your choice, see below | refund reopens the balance |
| Tokens | one `user_tokens` table with a type | two identical models would be waste | two tables |
| Service reference | customer owned table | the scope lists it as an entity | text on items |
| Weights | relative, 0 to 100, no sum rule | admin never has to rebalance after disabling one | percent totalling 100 |
| Health | one current row per gateway | cheap to read, failures live on attempts | append only samples |
| Branch | `invoices.branch_id` copied to payments | one indexed column, composite key stops mismatch | customer branch only |
| Attempt status | created, pending, succeeded, failed, cancelled | a timed out create stays pending (spec 0001 rule 17) | add `unknown` |
| Seed | roles, gateway configs, health rows | reset helper needs them, other seeds belong to rows 6, 7, 10 | demo data too |
| Compliance | no card data, fixed retention, no erasure | hosted checkout, assignment scope | erasure feature |

**Decisions I settled myself (you did not need to weigh these):**
- Roles, permissions and gateway rows use a uuid `id` plus a unique natural key (`name`, `key`, `gateway`), so every model follows `auditLog.prisma`. Runner up: the natural key as the primary key.
- `users.email` is stored lowercase with a CHECK and a unique index. Runner up: the `citext` extension, which Prisma does not model.
- `Currency` is a Postgres enum, so the database enforces the INR and USD allow list. Runner up: a text column with a CHECK.
- Sessions are one row per login, with the previous token hash and `rotated_at` for the reuse grace window (spec 0001 rule 5). Runner up: one row per issued token.
- Lockout lives on `users` (`failed_login_count`, `locked_until`), since row 12 needs it and adding columns later is cheap. Runner up: Redis counters only.
- A refund reserves its effect on three counters when it is created, and is undone if it fails, so two pending refunds cannot both claim the same money. Runner up: apply effects only on success and catch an overshoot late.
- The refund split follows the reason: `excess_collection` draws from `excess_minor`, every other reason reverses allocation. Runner up: let the admin pick the split.
- Attempts copy amount and currency from the payment through a composite foreign key. Runner up: a service level check.
- `routing_snapshot` is a json column on the attempt (country, eligible gateways, weights, pick). Runner up: one column per field.
- `payment_events.outcome` is an enum (applied, duplicate_state, stale, unmatched, failed) so admins can filter. Runner up: a free text note.
- Foreign keys are `RESTRICT`, and `invoice.status` includes `void` and `credited`. Runner up: `CASCADE` on child rows, which would let a delete erase money history.
- Credit note numbers come from a Postgres sequence, and gaps after a rollback are accepted. Runner up: a gapless counter table with a lock, which is slower and not needed here.
- `audit_logs.created_at` moves to `timestamptz(3)` in the operations migration, because spec 0001 rule 13 wants it on every model and the template used plain timestamps.
- The cleanup of expired idempotency keys, sessions and tokens is a later job, not part of this row.

## Rationale

The scope's "Done when" asks for constraints that prove the rules, and spec 0001 says one of them (no allocation beyond the amount due) is a sum across rows that a plain CHECK cannot express. A stored counter under the invoice lock turns that sum into a plain CHECK, so the rule is enforced by the database and a constraint test can prove it. That is why Option 2 (the lock only) loses: it leaves the one rule money depends on in application code. The composite foreign keys apply the same idea to currency, branch and amount mismatches, which would otherwise be silent bugs in three different services.

All tables at once (Option 3 rejected) matches the scope row, and the data model is the one thing that is expensive to change after services exist. The Tracer Bullet approach is still respected by ordering the migrations the way the first real payment needs them. The ledger (Option 4) is the better accounting model in the long run, but it needs a cross row rule too, and it is far beyond a two day build.

**Where you overrode my recommendation.** You chose credit notes for refunds, where I recommended that a refund of allocated money simply reopen the invoice balance. Credit notes are the more accurate record (the invoice keeps its original total and the refund is visible as a cancelled part of the sale), and I built the design around them: two invoice counters, an automatic credit note per refund of allocated money, and an invoice that never reopens. The cost to accept consciously is one more table, a number sequence and extra writes when a refund succeeds. If time runs short, cut `credit_notes` rows first and keep `credited_minor`, because the balance rules do not depend on the rows.

## Changes after the cross check

An independent read only review on a different model found 7 blockers and about 20 smaller items. You chose to apply my recommended fixes. The main changes, and what each replaced:

- **Counter formulas, the success rule and the lock order** are now written down. Before, the counters had no stated formula, a success with a due amount of 0 would have broken the `amount > 0` CHECK, and a late success had no payment transition.
- **One live payment per invoice now means `pending` or `failed`** (it was `pending` only). A failed payment is retried by adding an attempt, so a second payment cannot sit beside it and charge the customer twice. Runner up: keep `pending` only and have create payment find the failed one. It leaves a window where both can be paid.
- **One in flight attempt per payment** (partial unique on `created` and `pending`), so a replacement cannot start before reconciliation. This is what row 19 asks for.
- **More composite foreign keys**: refund to attempt and payment, credit note to refund, payment to the invoice's customer, event to attempt and payment, invoice to service reference owner. Runner up: service level checks, which are the silent bugs the model exists to prevent.
- **Every relation sets `Restrict` explicitly**, because Prisma's defaults (`SetNull`, `Cascade`) would contradict the no delete rule.
- **Partial indexes and Prisma**: the installed Prisma skill lists a `partialIndexes` preview feature, but the pinned 7.10.1 was not verified. The first build task is a spike with a fallback, so the plan does not depend on a guess.
- **New columns and rules**: `checkout_data` on attempts (checkout needs somewhere to keep the provider's redirect data), `refund_id` on events, `invoice_id` and `currency` where the composite keys need them, an enabled gateway must have weight above 0, refunds only on succeeded attempts, a void invoice takes no allocation, and a reversed refund is flagged for review. Runner up for the last one: allow `succeeded → failed` on refunds, which would silently reopen a credited invoice.
- **Idempotency**: keys are written as `completed` in the same transaction as the payment, so `in_progress` is unused for now (the row stays invisible until commit anyway).
- **Matching webhooks**: our own attempt or refund id first, the provider id second, because a webhook can arrive before the provider id is saved.

## Changes after the review

A fresh model read the built schema (`docs/reviews/2026-12-04-master.md`) and found one Major and five Minors. You chose to fold in the Major and the refund integrity fixes, and to leave the rest as follow ups.

- **The Major: a refund could reverse an allocation that does not exist.** Payment A2 holds only excess and has no allocation. A `customer_request` refund on it was accepted, a credit note was issued, the invoice moved from allocated to credited, and the counter helper reported no drift, because it started from allocations and never looked at refunds. The fix is the same nullable composite key idea already used for events: `refunds.allocation_id`, a CHECK that it is set exactly when `allocation_reversed_minor > 0`, and a composite key to the allocation of the same payment and invoice. Excess refunds leave it null, so the key is skipped for them. Runner up: a helper rule only, which would find the problem after the money moved instead of refusing it.
- **A credit note only for a succeeded refund.** The review suggested putting the refund `status` inside the foreign key target. I did not, because a column inside a unique index takes the stronger row lock whenever it is updated, and that lock conflicts with the `FOR KEY SHARE` lock child inserts take. It would bring back the deadlock the lock order finding is about, on the most updated column. A small trigger on `credit_notes` does the same job without touching a key. Runner up: the helper only, which finds it afterwards.
- **A refund only on a succeeded attempt.** A plain CHECK, `status = 'succeeded' OR refunded_minor = 0`, because the refund creation step adds to that counter in the same transaction. A refund row inserted without the counter is caught by the helper, which compares the counter with the refund rows.
- **Lock mode `FOR NO KEY UPDATE`.** Every child insert takes `FOR KEY SHARE` on its parents, and `FOR UPDATE` conflicts with it. Services never change key columns, so the weaker lock is enough, and a webhook can store its event while a refund holds the invoice.
- **Cross check of this update (a second model read it, you chose to apply the fixes):**
  - The credit note trigger was underspecified (timing, events, error code, constraint name) and could be bypassed by changing `credit_notes.refund_id`, so it now covers `INSERT OR UPDATE OF refund_id` and raises a named 23514.
  - "Succeeded is final" was false: a refund could still go `succeeded` to `failed` under its credit note. A second trigger, `refunds_status_final`, rejects any status change once a refund has left `pending`. Runner up: put the status in the credit note key, rejected above for the lock cost.
  - My lock rule was wrong in two places. Two columns written after creation, `payment_attempts.provider_reference` and `refunds.provider_refund_id`, sit in non partial unique indexes, so saving them takes the stronger lock. They are now saved in their own single statement transaction outside the lock order. The webhook also stores its event first, in its own short transaction.
  - The allocation row is now in the lock order (after the payment, before the attempt), a failed refund keeps its amounts and `allocation_id`, and the migration order and object names are fixed.
  - Prisma may refuse an optional relation that shares required columns with other relations, so the build starts with a spike and a named fallback (hand written key, excluded from drift), the same way the partial index question was handled.
- **Left out on purpose:** the single row invoice status CHECKs and the webhook event to gateway tie. Both are real, neither moves money, and each can be added later as one small migration. They are listed in Follow-up.
- **Where the review's fix was changed:** the status in key suggestion (above). Everything else follows the review.

## Changes after the second review

A second fresh model review (`docs/reviews/2026-12-04-master-pass-2.md`) confirmed the first Major is closed and found one gap in the spec itself.

- **A refund marked `failed` that later succeeds at the gateway.** `failed` is final (trigger), and marking a refund `failed` releases its reservation, so a late success cannot be recorded in the row, and the same money could be refunded again. Chosen: keep `failed` final and narrow what `failed` means. A refund is marked `failed` only on a definitive provider answer, and a timeout leaves it `pending` with its reservation. If the provider still contradicts a `failed` refund later, the event is stored with outcome `failed` and flagged for manual review, the same path the spec already has for a reversed refund. No schema change. Runner up: allow one more arrow, `failed` to `succeeded`, and re reserve the counters. Rejected because the money may have been reserved by another refund in the meantime, so the arrow could fail on its own CHECKs, and it would loosen the trigger that makes a credit note safe. A second runner up, never marking `failed` until some days pass, leaves money locked for no reason.
- **Cross check of this update (a second model read it, you chose to apply the fixes):** it agreed that keeping `failed` final is right, and added six fixes, all wording in the spec with no schema change. The flag now has fixed codes (`late_refund_success`, `refund_reversed`, `amount_mismatch`) and `processed_at` set, because outcome `failed` alone could not tell a late success from a mismatched amount. The refusal covers the whole payment, not the attempt, because the released money belongs to the payment's allocation. "Definitive failure" is defined (a parseable 4xx, not 409, 429 or an idempotency conflict), and a refund the provider does not know is sent again with our refund id. An admin resolves a flag in two ways, and the over refund case is written down as a limitation recovered outside the system. The second review's three nits were added to Follow-up. Runner up for the reservation: keep it held until the review, which changes the counter formulas and is a new decision for a rare case.
- **Where the risk remains:** between the late success and the admin's review, a new refund on the same attempt is possible. Row 21 closes that by refusing a refund while a flagged late success is unreviewed. That needs a review marker column on `payment_events`, which is additive and belongs to row 21.
- **Two code only items** (stale model comments, a fragile fault injection test) became build task 15. The nits stay in Follow-up.

## Spec 0001 refinements

- **Rule 9:** the unique key is `(gateway, dedupe_key)`, in the table `payment_events` (the column was called provider there).
- **Rule 11:** the invoice lock stays, taken as `FOR NO KEY UPDATE` so it does not block the `FOR KEY SHARE` that child inserts take. A counter CHECK now also makes the over allocation impossible at the database level.
- **Rule 12:** idempotency lives in `idempotency_keys` with unique `(user_id, scope, key)` and an expiry, not as columns on `payments`. The partial unique index for one pending payment per invoice is as described.
- **Rule 13:** `timestamptz(3)` is applied to `audit_logs.created_at` as well.
