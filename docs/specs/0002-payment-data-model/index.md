# 0002. Payment data model

**Date**: 2026-12-04
**Status**: In Progress

## Summary

This spec fixes every database table the payment platform needs: 22 new tables, built in four migrations (database change files) by area, plus a fifth, `refund_integrity`, added after the first review. The design makes PostgreSQL itself refuse the mistakes that matter most with money: paying more than an invoice is worth, two live payments for one invoice, a duplicate webhook, or a payment whose customer, currency or branch does not match its invoice. Refunds issue credit notes (a record that cancels part of a sale), as you chose. Later rows add services and screens on top without changing this shape.

## Requirements

**User stories**:
- As an admin, I want the database to refuse impossible money states so that a bug in a service cannot over collect or over allocate.
- As a customer, I want my invoice, payment, attempts and refunds recorded exactly once, even when a request or a webhook arrives twice.
- As staff, I want every payment tied to a branch so that I only see records in my own branches.
- As a developer, I want one agreed schema so that rows 6 to 22 build services against it without redesigning tables.

**Acceptance criteria** (the contract, each criterion is IDed and independently checkable):
- **AC-1**: All migrations apply from an empty database, in order (identity, billing, payments, operations), and a drift check (`prisma migrate diff` from the migrations to the schema files, using a shadow database) reports no difference, partial indexes included.
- **AC-2**: A second `allocations` row for the same `(payment_id, invoice_id)` is rejected by a unique constraint.
- **AC-3**: An invoice cannot reach `allocated_minor + credited_minor > total_minor`, and neither counter can go below 0. The database rejects the write (CHECK constraint).
- **AC-4**: Duplicates are rejected by unique constraints: `payment_events (gateway, dedupe_key)`, `idempotency_keys (user_id, scope, key)`, `payment_attempts (gateway, provider_reference)`, `payment_attempts (payment_id, attempt_number)`, `credit_notes (refund_id)`, `refunds (gateway, provider_refund_id)`.
- **AC-5**: At most one payment per invoice is live, meaning `pending` or `failed` (partial unique index). A `failed` payment is retried by adding an attempt to it, so a new payment is only possible after the old one is `paid` or `cancelled`. At most one attempt per payment is in flight, meaning `created` or `pending` (partial unique index).
- **AC-6**: Composite foreign keys reject: a payment whose customer, branch or currency differs from its invoice; an attempt whose amount or currency differs from its payment; an allocation whose invoice or currency differs from its payment; a refund whose attempt belongs to another payment or has another gateway or currency; a credit note whose invoice, currency or amount differs from its refund; an invoice whose service reference belongs to another customer; a webhook event whose attempt belongs to another payment; and a refund whose allocation belongs to another payment or invoice.
- **AC-7**: Row level CHECKs hold: payment, attempt, allocation, refund, credit note and invoice item amounts are positive where required, `payments.refunded_minor <= collected_minor`, `payment_attempts.refunded_minor <= amount_minor`, `allocations.reversed_minor <= amount_minor`, a refund's split adds up to its amount and only one part is used, a refund has an `allocation_id` exactly when `allocation_reversed_minor > 0`, an attempt that is not `succeeded` has `refunded_minor = 0`, `reason = 'excess_collection'` exactly when `excess_portion_minor > 0`, a gateway weight is 0 to 100 and positive when the gateway is enabled, `users.email = lower(email)`, `customers.billing_country` is two capital letters, invoice item `amount_minor = quantity * unit_amount_minor`, and a webhook event with an attempt also has its payment.
- **AC-8**: Relationship rules hold: one customer per user (unique `user_id`), one live token per user and token type, one credit note per refund, one row per gateway in `gateway_configs` and `gateway_health`.
- **AC-9**: Every money column is a `bigint` with a currency from the `Currency` enum (INR, USD) on the same row, except invoice items, which inherit the invoice's currency. Every timestamp is `timestamptz(3)` (including `audit_logs.created_at`), and every status is a Postgres enum with a default.
- **AC-10**: The test reset helper re seeds the 3 roles, the 3 `gateway_configs` rows (Stripe enabled with weight 100, Razorpay and Cashfree disabled with weight 0) and the 3 `gateway_health` rows (healthy), and running it twice changes nothing.
- **AC-11**: Every foreign key is `ON DELETE RESTRICT` and `ON UPDATE RESTRICT`, written explicitly on every `@relation` in the Prisma schema (Prisma's defaults are `SetNull` and `Cascade`). Deleting a referenced row, or changing a referenced key, is rejected.
- **AC-12**: A reusable test helper recomputes every stored counter from its source rows (formulas below) and fails on any difference. It also checks the refund links: every succeeded refund that reverses allocation has exactly one credit note, and no other refund has one. It is proven to pass on valid data, to catch a deliberately drifted counter and to catch a missing credit note, and rows 9, 19 and 21 call it in their own tests.
- **AC-13**: A refund is tied to real money, not to a counter alone. A refund that reverses allocation (`allocation_reversed_minor > 0`) names an allocation of its own payment and invoice (`allocation_id`, composite foreign key), so an invoice can never move from allocated to credited because of a payment that never allocated to it. No refund counter can sit on an attempt that is not `succeeded` (CHECK). A credit note can only be inserted for a `succeeded` refund, and a refund whose status has left `pending` cannot change status again (two triggers), so a failed refund can never stand under a credit note. All three work through the Prisma client with `connect`, the path rows 9, 19 and 21 use.

## Decision

**Chosen option**: Option 1: Full normalised model, database enforced invariants, four migrations by domain.

Create all 22 tables now, in four migrations (identity, billing, payments, operations). A fifth migration, `refund_integrity`, adds the refund to allocation link and two rules the review found. Keep money rules in the database itself: counter columns with CHECKs, composite foreign keys and partial unique indexes. Services still lock rows in a fixed order before they change any counter. Partial unique indexes are declared in the Prisma schema through the `partialIndexes` preview feature if the pinned Prisma (7.10.1) supports them (first build task checks); otherwise they are hand written SQL in the migrations, excluded from the drift check and guarded by the constraint tests. CHECK constraints (and the two triggers) are always hand written SQL in the migrations, because Prisma has no syntax for them.

**Implementation skills**: `prisma-cli` (`prisma/skills`, `.claude/skills/prisma-cli/`) · `prisma-client-api` (`prisma/skills`, `.claude/skills/prisma-client-api/`) · `prisma-upgrade-v7` (`prisma/skills`, `.claude/skills/prisma-upgrade-v7/`, lists the `partialIndexes` preview feature)

## Feature design

**Conventions on every table** (Prisma files follow `auditLog.prisma`):
- One model per file in `prisma/schema/`, named in camelCase. `id` is `uuid(7)` stored as `@db.Uuid`. Fields are camelCase mapped to snake_case with `@map`, the table name is plural with `@@map`, and indexes are named `<model>_<columns>_index`. `created_at` and `updated_at` are `@db.Timestamptz(3)`.
- The money column suffix is `_minor` (`bigint`), next to a `currency Currency` column.
- **Every `*_id` column is a foreign key** to its table (those not named in a composite key below are plain foreign keys), `ON DELETE RESTRICT ON UPDATE RESTRICT`, set explicitly with `onDelete: Restrict, onUpdate: Restrict` on every `@relation`. Optional relations too.
- Postgres does not index foreign key columns by itself, so every foreign key column that is not already the start of a unique or composite index gets an index.
- **Defaults**: `invoices.status = open`, `payments.status = pending`, `payment_attempts.status = created`, `refunds.status = pending`, `outbox_events.status = pending`, `idempotency_keys.status = completed`, `gateway_health.status = healthy`, `users.status = active`. `now()` defaults for `invoices.issued_at`, `payment_events.received_at`, `credit_notes.issued_at`, `outbox_events.available_at`.
- The enum column for the payment provider is named `gateway` (spec 0001 says provider; same thing).

**Enums**: `Currency` (INR, USD) · `Gateway` (stripe, razorpay, cashfree) · `UserStatus` (active, suspended) · `UserTokenType` (email_verification, password_reset) · `SessionRevokeReason` (logout, logout_all, password_change, password_reset, reuse_detected, admin) · `InvoiceStatus` (open, paid, void, credited) · `PaymentStatus` (pending, paid, failed, cancelled) · `AttemptStatus` (created, pending, succeeded, failed, cancelled) · `RefundStatus` (pending, succeeded, failed) · `RefundReason` (customer_request, excess_collection, other) · `IdempotencyStatus` (in_progress, completed) · `GatewayHealthStatus` (healthy, degraded, down) · `OutboxStatus` (pending, sent, dead) · `PaymentEventOutcome` (applied, duplicate_state, stale, unmatched, failed).

**Data model sketch**

Migration 1, identity:

| Table | Fields (R = required, N = nullable) | Keys, links and rules |
|---|---|---|
| `roles` | name R | unique name. Seeded: customer, staff, admin |
| `permissions` | key R (e.g. `payments.reconcile`), description N | unique key. The list is seeded by row 10 |
| `role_permissions` | role_id R, permission_id R | unique (role_id, permission_id) |
| `branches` | code R, name R, active R (default true) | unique code |
| `users` | email R, password_hash R, role_id R, status R, email_verified_at N, failed_login_count R (default 0), locked_until N | FK role_id → roles. unique email. CHECK `email = lower(email)` |
| `user_branches` | user_id R, branch_id R | unique (user_id, branch_id) |
| `sessions` | user_id R, refresh_token_hash R, previous_refresh_token_hash N, rotated_at N, expires_at R, revoked_at N, revoked_reason N, last_used_at N, ip_address N, user_agent N | unique refresh_token_hash. Index (user_id), (expires_at), (previous_refresh_token_hash) for the reuse lookup. One row per login |
| `user_tokens` | user_id R, type R, token_hash R, expires_at R, used_at N | unique token_hash. Partial unique (user_id, type) WHERE used_at IS NULL. Issuing a new token deletes the user's unused token of that type in the same transaction |

Migration 2, billing:

| Table | Fields | Keys, links and rules |
|---|---|---|
| `customers` | user_id R, name R, phone N, billing_country N (char 2), billing_country_verified_at N | unique user_id (1:1 with users). CHECK billing_country matches `^[A-Z]{2}$`. The two billing columns are set together, only by the seed or an admin action, and no customer facing DTO accepts them |
| `service_references` | customer_id R, code R, label R | unique (customer_id, code). unique (id, customer_id) (FK target) |
| `invoices` | number R, customer_id R, branch_id R, service_reference_id N, currency R, total_minor R, allocated_minor R (default 0), credited_minor R (default 0), status R, issued_at R, due_at N | unique number. unique (id, customer_id, branch_id, currency) (target of the payment FK). Composite FK (service_reference_id, customer_id) → service_references (id, customer_id). CHECK total_minor > 0, allocated_minor >= 0, credited_minor >= 0, allocated_minor + credited_minor <= total_minor. Index (customer_id, issued_at), (branch_id, status) |
| `invoice_items` | invoice_id R, description R, quantity R, unit_amount_minor R, amount_minor R | CHECK quantity > 0, unit_amount_minor >= 0, amount_minor = quantity * unit_amount_minor. Currency comes from the invoice. The invoice creator (seed or row 7) makes `total_minor` equal the sum of item amounts in one transaction, and row 7 tests it |

Migration 3, payments:

| Table | Fields | Keys, links and rules |
|---|---|---|
| `payments` | customer_id R, invoice_id R, branch_id R, amount_minor R, currency R, status R, collected_minor R (default 0), excess_minor R (default 0), refunded_minor R (default 0) | Composite FK (invoice_id, customer_id, branch_id, currency) → invoices. unique (id, invoice_id, currency) (allocation FK target). unique (id, amount_minor, currency) (attempt FK target). Partial unique (invoice_id) WHERE status IN ('pending', 'failed'). Partial index (branch_id, created_at) WHERE excess_minor > 0 (review list). CHECK amount_minor > 0, collected_minor >= 0, excess_minor >= 0, refunded_minor >= 0, refunded_minor <= collected_minor, excess_minor <= collected_minor. Index (customer_id, created_at), (branch_id, status, created_at) |
| `payment_attempts` | payment_id R, attempt_number R, gateway R, status R, amount_minor R, currency R, provider_reference N, checkout_data N (json, non secret values only: the Stripe checkout URL, Razorpay order id, Cashfree payment session id), refunded_minor R (default 0), routing_snapshot R (json), failure_code N, failure_message N, started_at N, completed_at N | Composite FK (payment_id, amount_minor, currency) → payments. unique (payment_id, attempt_number). unique (gateway, provider_reference) (nulls allowed). unique (id, payment_id) (event FK target). unique (id, payment_id, gateway, currency) (refund FK target). Partial unique (payment_id) WHERE status IN ('created', 'pending'). CHECK attempt_number >= 1, amount_minor > 0, refunded_minor >= 0, refunded_minor <= amount_minor, status = 'succeeded' OR refunded_minor = 0. Index (payment_id), (status, created_at) for stale attempt sweeps |
| `payment_events` | gateway R, dedupe_key R, event_type R, payload R (json), provider_event_at N, received_at R, processed_at N, outcome N, processing_error N, payment_id N, attempt_id N, refund_id N | unique (gateway, dedupe_key). FKs to payments, refunds, and composite FK (attempt_id, payment_id) → payment_attempts (id, payment_id), all nullable until matched. CHECK `attempt_id IS NULL OR payment_id IS NOT NULL`. Partial index (received_at) WHERE processed_at IS NULL. Stored only after the signature is verified |
| `allocations` | payment_id R, invoice_id R, currency R, amount_minor R, reversed_minor R (default 0) | unique (payment_id, invoice_id). unique (id, payment_id, invoice_id) (refund FK target). Composite FK (payment_id, invoice_id, currency) → payments (id, invoice_id, currency). FK invoice_id → invoices. CHECK amount_minor > 0, reversed_minor >= 0, reversed_minor <= amount_minor |
| `refunds` | payment_id R, attempt_id R, invoice_id R, allocation_id N, gateway R, amount_minor R, currency R, status R, reason R, allocation_reversed_minor R (default 0), excess_portion_minor R (default 0), provider_refund_id N, requested_by_id R, failure_code N, completed_at N | Composite FK (attempt_id, payment_id, gateway, currency) → payment_attempts. Composite FK (payment_id, invoice_id) → payments (id, invoice_id). Composite FK (allocation_id, payment_id, invoice_id) → allocations (id, payment_id, invoice_id), skipped when `allocation_id` is null. FK requested_by_id → users. unique (gateway, provider_refund_id). unique (id, invoice_id, currency, allocation_reversed_minor) (credit note FK target). CHECK amount_minor > 0, allocation_reversed_minor >= 0, excess_portion_minor >= 0, allocation_reversed_minor + excess_portion_minor = amount_minor, allocation_reversed_minor = 0 OR excess_portion_minor = 0, (reason = 'excess_collection') = (excess_portion_minor > 0), (allocation_reversed_minor > 0) = (allocation_id IS NOT NULL). Index (allocation_id), (status, created_at) for the stuck refund sweep. Trigger `refunds_status_final` (before update of `status`) raises 23514 with constraint name `refunds_status_final_check` when the old status is not `pending` |
| `credit_notes` | number R (sequence), invoice_id R, refund_id R, currency R, amount_minor R, issued_at R | unique number (Prisma `autoincrement`), unique refund_id (1:1 with refunds). Composite FK (refund_id, invoice_id, currency, amount_minor) → refunds (id, invoice_id, currency, allocation_reversed_minor). CHECK amount_minor > 0. Trigger `credit_notes_refund_succeeded` (before insert, or update of `refund_id`) raises 23514 with constraint name `credit_notes_refund_succeeded_check` unless the refund is `succeeded` |
| `idempotency_keys` | user_id R, scope R (e.g. `payments.create`, `refunds.create`), key R, request_hash R (SHA 256 hex of the canonical request body), status R, resource_type N, resource_id N, expires_at R | unique (user_id, scope, key). Index (expires_at) for the 24 hour cleanup |

Migration 4, operations:

| Table | Fields | Keys, links and rules |
|---|---|---|
| `gateway_configs` | gateway R, enabled R, weight R, updated_by_id N | unique gateway. CHECK weight BETWEEN 0 AND 100, CHECK NOT enabled OR weight > 0. Never holds credentials |
| `gateway_health` | gateway R, status R, consecutive_failures R (default 0), last_success_at N, last_failure_at N, last_error_code N | unique gateway |
| `outbox_events` | type R, aggregate_type R, aggregate_id R, payload R (json), status R, attempts R (default 0), available_at R, sent_at N, last_error N, request_id N | Partial index (available_at) WHERE status = 'pending'. When the relay claims a row it moves `available_at` forward by a lease, and the sweep re drives a row whose lease ran out. Money inside payload is a decimal string (spec 0001 rule 10) |
| `audit_logs` (exists) | no new columns | `created_at` altered to `timestamptz(3)` with `USING created_at AT TIME ZONE 'UTC'`, and `@db.Timestamptz(3)` in `auditLog.prisma`. `actor` stays text with no foreign key, so history outlives users. New audit actions belong to row 13 |

**Relationships**: role 1:N users. User 1:1 customer. User N:M branches (user_branches). Branch 1:N invoices and payments. Customer 1:N invoices, payments, service_references. Invoice 1:N invoice_items, payments, allocations, credit_notes. Payment 1:N attempts, allocations (one per invoice, so one in practice), refunds, events. Attempt 1:N refunds, events. Refund 1:N events, 1:0..1 credit note.

**How the counters work** (stored values that let the database enforce rules; each is changed only inside a transaction that holds the locks below, and the AC-12 helper checks that each equals its formula):

| Counter | Meaning | Formula the helper checks |
|---|---|---|
| `invoices.allocated_minor` | money applied to this invoice and still held | Σ allocations.amount_minor − Σ succeeded refunds.allocation_reversed_minor |
| `invoices.credited_minor` | part of the sale cancelled by credit notes | Σ succeeded refunds.allocation_reversed_minor (= Σ credit_notes.amount_minor) |
| `allocations.reversed_minor` | allocation reserved for refund | Σ pending and succeeded refunds.allocation_reversed_minor for that allocation (`refunds.allocation_id`) |
| `payments.collected_minor` | total of succeeded attempt amounts | Σ succeeded attempts.amount_minor |
| `payments.refunded_minor`, `payment_attempts.refunded_minor` | pending and succeeded refunds | Σ pending and succeeded refunds.amount_minor (per payment, per attempt) |
| `payments.excess_minor` | collected money that was never allocated and still awaits refund or review | collected_minor − Σ allocations.amount_minor − Σ pending and succeeded refunds.excess_portion_minor |

Amount due = `total_minor − credited_minor − allocated_minor`, and counts as 0 when the invoice is `void`. A refund moves the same amount from allocated to credited, so the due amount never rises and an invoice never reopens. **Display rule:** screens show the refunded amount as the sum of succeeded refund rows. The counters include pending refunds and exist for limits only.

**Lock order.** Every money transaction locks rows in this order: invoice, then payment, then allocation, then attempt, then refund (`SELECT ... FOR NO KEY UPDATE`), attempt creation included. It is `FOR NO KEY UPDATE`, not `FOR UPDATE`, because every child insert (event, attempt, refund, allocation, credit note) takes a `FOR KEY SHARE` lock on its parents, and `FOR UPDATE` conflicts with that, so a webhook insert could deadlock with a refund. For the same reason a money transaction never changes a key column, meaning any column of a non partial unique index or of a composite key target. Status and counter columns are deliberately in no such index, so updating them keeps the weaker lock. Two columns are written after creation and do sit in a unique index: `payment_attempts.provider_reference` and `refunds.provider_refund_id` (null to the gateway's answer). A service saves each in its own single statement transaction, outside the lock order and holding no other lock, so the stronger lock is short and cannot join a wait cycle. A webhook handler stores its event row (matched or not) in its own short transaction first, because that insert only takes `FOR KEY SHARE` and must not wait inside a lock chain. It then reads the ids it needs without locking, locks in the order above and re reads before it decides.

**Success rule (rows 9 and 19 implement it; the data model fixes it).** When an attempt reaches `succeeded`, under the locks above:
1. `payments.collected_minor += attempt amount`.
2. Due is 0 if the invoice is `void`, else `total − credited − allocated`. If the payment has no allocation yet and due > 0, insert the allocation for `min(attempt amount, due)` and add the remainder, if any, to `payments.excess_minor`. If the payment already has an allocation, or due is 0, insert no allocation (an allocation of 0 is impossible) and add the whole attempt amount to `excess_minor`.
3. The payment becomes `paid` (from `pending`, `failed` or `cancelled`), and the invoice status is recomputed.
4. If the provider reports an amount that differs from the attempt's, change nothing: record the event with outcome `failed` and flag it for review.

**Invoice status recompute.** `void` stays `void`. Otherwise, with due = total − credited − allocated: due > 0 is `open`; due = 0 and allocated > 0 is `paid`; due = 0 and allocated = 0 is `credited`. An invoice can be `void` only when it has no `pending` or `failed` payment and no allocation (cancel the payments first).

**State transitions** (the database allows any value in the enum; services enforce the arrows):
- Invoice: `open → paid` · `paid → credited` (a full refund) · `open → void`. A partial refund leaves the invoice `paid`.
- Payment: `pending → paid` (first success) · `pending → failed` (latest attempt failed and no attempt is `created` or `pending`) · `failed → pending` (a retry adds an attempt, row 19) · `pending → cancelled` and `failed → cancelled` (only by an explicit customer or admin action) · `failed → paid` and `cancelled → paid` (a late success, see the success rule). `paid` is final.
- Attempt: `created` means the row exists before the gateway call. `pending` means the call was sent, whether answered or timed out (spec 0001 rule 17). Arrows: `created → pending → succeeded | failed | cancelled`, and `created → failed` when the create is rejected. `succeeded` is final and any other state may move to it (a late success after we marked it failed is real money). `failed` and `cancelled` are otherwise final. A replacement attempt is impossible until the in flight one is settled (AC-5), which forces reconciliation first.
- Refund: `pending → succeeded | failed`. Both end states are final in the database (trigger). A refund is marked `failed` only on a definitive provider failure (see the Value sourcing table). If a provider later reverses a succeeded refund, or reports success for a refund we marked `failed`, the refund row does not change: the event is stored with outcome `failed`, a fixed `processing_error` code of `late_refund_success` (or `refund_reversed` for a reversed succeeded refund), and `processed_at` set, which is what flags it for manual review (the other `failed` reason is `amount_mismatch`, success rule step 4). Setting `processed_at` keeps the retry index from picking the event up again. The reservation of a `failed` refund was already released, so until an admin reviews the flagged event the same money could be refunded again (see Consequences and Follow-up). Disputes and chargebacks are a known limitation.

**Refund lifecycle in the database** (row 21 implements it; the shape is fixed here):
1. Create, in one transaction under the lock order: the attempt must be `succeeded`. Check the amount against `payment_attempts.amount_minor − refunded_minor`, then add it to `payment_attempts.refunded_minor` and `payments.refunded_minor`. Copy `invoice_id` from the payment. Reason `excess_collection` takes the amount from `payments.excess_minor` (set `excess_portion_minor`). Any other reason reverses allocation: set `allocation_id` to the payment's allocation row (found by `payment_id` and `invoice_id`, locked after the payment), set `allocation_reversed_minor`, and add it to that allocation's `reversed_minor`. A payment with no allocation cannot take this path, and the database rejects the row. Insert the refund as `pending`.
2. On `succeeded`: for allocation refunds, lower `invoices.allocated_minor`, raise `invoices.credited_minor`, recompute the invoice status, insert the credit note (amount = `allocation_reversed_minor`). Excess refunds create no credit note.
3. On `failed`: undo step 1 in one transaction. The refund row keeps its amounts and its `allocation_id`; only `status`, `failure_code` and `completed_at` change (zeroing the amounts would break the split CHECK). A refund that has left `pending` never changes status again (trigger). Because `failed` releases the reservation and cannot be undone, a refund is marked `failed` only on a definitive provider answer, never on a timeout.
4. A refund stuck `pending` keeps its reservation. The row 20 and 21 sweep reconciles pending refunds using the (status, created_at) index.

**API surface**: none. This row ships the schema, a reference data seed function, the counter check helper and constraint tests. Controllers and services arrive with rows 6 to 22.

**Value sourcing** (every derived or required value names where it comes from, so later rows do not invent one):

| Action | Value produced / displayed | Source |
|---|---|---|
| Register | `customers.name` | the registration form (row 6 requires it) |
| Seed or admin action | `customers.billing_country` and `billing_country_verified_at` | set together by the seed or an admin endpoint only. No customer DTO accepts them |
| Create payment | `amount_minor` | invoice `total_minor − credited_minor − allocated_minor`, read under the invoice lock. Refused when the invoice is `void` or the due is 0. Never from the request |
| Create payment | `branch_id`, `currency`, `customer_id` | copied from the invoice row (the composite FK rejects a mismatch) |
| Create payment | idempotency record | `idempotency_keys`: user from the session, scope `payments.create`, key from the `Idempotency-Key` header, `request_hash` of the canonical body, status `completed` written in the same transaction as the payment, `expires_at` = Clock now + 24 hours. A different key for the same invoice returns the live payment when the customer owns it, else 409 |
| Create attempt | `attempt_number` | highest number for the payment + 1, under the locks |
| Create attempt | `gateway`, `routing_snapshot` | chosen by routing (row 17) from `customers.billing_country` and `gateway_configs`. The snapshot records country, eligible gateways, weights and the pick. When no gateway is eligible the request fails with 503 |
| Create attempt | `amount_minor`, `currency` | copied from the payment (the composite FK rejects a mismatch) |
| Create attempt | `provider_reference`, `checkout_data` | the gateway's answer to the create call (null until it answers). Saved in its own single statement transaction, outside the lock order. Our attempt id is sent as the provider side key (spec 0001 rule 17) |
| Store webhook | `dedupe_key` | Stripe `event.id`, Razorpay `x-razorpay-event-id` header, Cashfree SHA 256 of the raw body (spec 0001 rule 9) |
| Store webhook | `provider_event_at` | the provider's own event timestamp in the payload (for out of order checks) |
| Store webhook | `payment_id`, `attempt_id`, `refund_id` | match on our own attempt or refund id first (sent to the provider as metadata, receipt, order id or the refund side key), then on `provider_reference` or `provider_refund_id`. A webhook that arrives before the provider id is saved still matches on our id |
| Allocate | `allocations.amount_minor`, `currency` | the success rule above, under the locks. `currency` from the payment |
| Show amount due | amount due | derived from the three invoice columns and status, not stored |
| Show refunded amount | refunded amount | Σ succeeded `refunds.amount_minor`, from the refund rows |
| Refund | `requested_by_id` | the signed in admin's user id |
| Refund | `invoice_id` | copied from the payment |
| Refund | `provider_refund_id` | the gateway's answer (null until it answers). Saved in its own single statement transaction, outside the lock order |
| Refund | `status` becomes `failed` | only a definitive provider answer. Definitive means a 4xx answer with a provider error body that parses, excluding 409, 429 and idempotency conflicts, or a failed refund event (row 21 maps each gateway's event names and checks them against the gateway docs). A 5xx, an unparseable body, a timeout, a network error or no answer leaves it `pending` with its reservation. When the sweep finds the provider has no such refund, it sends the create again with the same provider side key (our refund id) and treats that answer as definitive |
| Credit note | `number` | Postgres sequence through Prisma `autoincrement` (gaps are possible after a rollback and are accepted) |
| Credit note | `invoice_id`, `currency`, `amount_minor` | copied from the refund (`invoice_id`, `currency`, `allocation_reversed_minor`) |
| Invoice | `number` | the seed or the invoice creator, in the form `INV-000001`, unique. Row 7 decides the generator |
| Route a payment | billing country | `customers.billing_country`, only when `billing_country_verified_at` is set. Otherwise only Stripe is eligible |

**Key invariants**:
- Over allocation is impossible: `allocated_minor + credited_minor <= total_minor` is a CHECK, and services still lock in the fixed order so two writers queue up instead of failing late.
- One allocation per payment and invoice pair, and an allocation can only point at the payment's own invoice and currency.
- A payment matches its invoice in customer, currency and branch. An attempt matches its payment in amount and currency. A refund matches its attempt's payment, gateway and currency. A credit note matches its refund.
- At most one live payment (`pending` or `failed`) per invoice, and at most one in flight attempt per payment. A `failed` payment is retried by adding an attempt.
- A refund can never exceed what an attempt collected (`refunded_minor <= amount_minor`), counting pending refunds, and only a `succeeded` attempt can be refunded (an attempt that is not `succeeded` cannot hold a refund counter above 0).
- A refund that reverses allocation names a real allocation of its own payment and invoice, so a payment that never allocated cannot move an invoice from allocated to credited.
- A credit note exists only for a `succeeded` refund that reversed allocation, and each such refund has exactly one (the helper checks the exactly one half). A refund cannot change status once it has left `pending`.
- A refund is marked `failed` only on a definitive provider failure. A timeout leaves it `pending`, because `failed` releases the reservation and is final.
- A webhook, an idempotency key, a provider reference and a credit note are each stored once.
- An invoice never reopens after payment, and a `void` invoice receives no allocation (a late success goes to excess).
- Money is exact integers in minor units with an allow listed currency. No float anywhere.
- Financial rows are never deleted or re keyed. Users are suspended, not deleted.
- Credentials never live in these tables. `gateway_configs` holds flags and weights only.

**Security model**:
- Tables are reached only through services using `DatabaseService`. Authorization is decided by rows 6 and 10. No table is exposed directly.
- Passwords are stored only as Argon2id hashes. Refresh, verification and reset tokens are stored only as SHA 256 hashes (they are long random values), never in clear. `password_hash` and every `*_token_hash` are never returned by an API (Prisma `omit`).
- Compliance scope: PCI DSS applies in principle. Card numbers and CVVs never reach this system because checkout is hosted by the gateway, so no table has a place for them. `payment_attempts.checkout_data` holds non secret values only, and `payment_events.payload` stores verified provider payloads as they arrive and is never logged. This is an assignment build, not a production compliance claim.
- Retention: payment events, payments, refunds and credit notes are kept. `sessions`, `user_tokens` and `idempotency_keys` are cleaned by jobs added with their features. No personal data erasure feature.
- Audit: money and access changes are audited in the same transaction (row 13 and spec 0001 rule 11). `audit_logs.actor` stays text so history outlives users.

**Configuration required**: none for the application. CI needs a shadow database URL for the drift check (`shadowDatabaseUrl` in `prisma.config.ts`, from the environment).

**Critical test scenarios** (each maps to an acceptance criterion; each constraint test runs raw SQL against the `app_test` database and expects the PostgreSQL error code, 23505 unique, 23514 check, 23503 foreign key):
- Happy path: migrate an empty database, run the seed function twice, and run the drift check, verifies **AC-1**, **AC-10**
- Failure case: insert two allocations for one pair, verifies **AC-2**
- Failure case: raise `invoices.allocated_minor` past the total, and set `credited_minor` so the sum exceeds the total, verifies **AC-3**
- Failure case: insert a duplicate webhook event, idempotency key, provider reference, attempt number, credit note and provider refund id, verifies **AC-4**
- Failure case: insert two `pending` payments for one invoice, then a `pending` beside a `failed` one (both rejected), then a `pending` beside a `paid` one (allowed). Insert a second `created` attempt beside a `pending` one (rejected), verifies **AC-5**
- Failure case: insert a payment with another customer, branch or currency, an attempt with another amount, an allocation for a different invoice or currency, a refund whose attempt belongs to another payment, a credit note with another amount, an invoice with another customer's service reference, an event whose attempt belongs to another payment, verifies **AC-6**
- Failure case: break each row level CHECK listed in AC-7 once, including an enabled gateway with weight 0, verifies **AC-7**
- Failure case: second customer for one user, second live token, second health row for one gateway, verifies **AC-8**
- Happy path: a catalog test reads `information_schema` and asserts every money column is `bigint`, every timestamp is `timestamp with time zone`, and every status column has a default, verifies **AC-9**
- Failure case: delete a customer, invoice, payment and branch that other rows reference, and update a referenced key, verifies **AC-11**
- Failure case: a refund that reverses allocation with no `allocation_id`; one that names another payment's allocation; an excess refund that names an allocation; a refund on a payment that has no allocation; a refund counter above 0 on an attempt that is not `succeeded`; a credit note for a `pending` and for a `failed` refund (rejected) and for a `succeeded` one (accepted); a status change on a refund that has already left `pending` (rejected); and a catalog check that both triggers exist in `pg_trigger`, because the drift check cannot see them, verifies **AC-6**, **AC-7**, **AC-13**
- Happy path: create invoice, payment, attempt, allocation, refund and credit note through the Prisma client with `connect`, then run the counter helper, verifies **AC-13**
- Consistency: build rows by hand for allocate, double success, late success, due 0, refund, and failed refund (as plain inserts that mirror the lifecycle above), run the counter helper (passes), then drift one counter, then delete one credit note (the helper fails each time), verifies **AC-12**

## Build plan

Order follows Tracer Bullet: the domains come in the order the first real payment needs them (people, invoices, payments, then the machinery around them), and each migration is applied and checked on its own. A short spike goes first because the partial index decision affects every later task.

1. [x] Spike: enable `previewFeatures = ["partialIndexes"]` in the generator, declare one partial unique index in a scratch model, run `migrate dev` and the drift check, and decide how partial indexes are managed (declared in the schema, or hand written SQL excluded from the drift check). Also add `shadowDatabaseUrl` to `prisma.config.ts` and the CI environment. Record the result in `prisma/AGENTS.md`, satisfies **AC-1**
2. [x] Add the shared enums and the identity models (`role`, `permission`, `rolePermission`, `branch`, `user`, `userBranch`, `session`, `userToken`) as one file each, with explicit `onDelete` and `onUpdate` Restrict. Create migration `identity` with `--create-only`, then add the hand written SQL (lowercase email CHECK, live token index if not declared in the schema), satisfies **AC-1**, **AC-7**, **AC-8**, **AC-9**, **AC-11**
3. [x] Add the billing models (`customer`, `serviceReference`, `invoice`, `invoiceItem`) and migration `billing` with the counter CHECKs, the item amount CHECK and the composite keys, satisfies **AC-3**, **AC-6**, **AC-7**, **AC-8**, **AC-9**, **AC-11**
4. [x] Add the payments models (`payment`, `paymentAttempt`, `paymentEvent`, `allocation`, `refund`, `creditNote`, `idempotencyKey`) and migration `payments` with every composite foreign key, the two live indexes and every CHECK in the tables above, satisfies **AC-2**, **AC-4**, **AC-5**, **AC-6**, **AC-7**, **AC-9**, **AC-11**
5. [x] Add `gatewayConfig`, `gatewayHealth`, `outboxEvent` and migration `operations`, including the `audit_logs.created_at` alteration (with the `USING` clause) and the `auditLog.prisma` change, satisfies **AC-7**, **AC-8**, **AC-9**
6. [x] Write `seedReferenceData(db)` (idempotent upserts for roles, gateway configs, gateway health) and call it from `test/resetDatabase.ts`, satisfies **AC-10**
7. [x] Write the counter check helper (`test/helpers/assertCountersConsistent.ts`) that runs the formulas in the counter table and fails on any difference, satisfies **AC-12**
8. [x] Write the constraint tests in `test/dataModel.e2e-spec.ts` (one test per rule, raw SQL, expecting the error code), the catalog test, and the counter helper test (valid data passes, a drifted counter fails), satisfies **AC-1** to **AC-12**
9. [x] Add a CI step that runs `prisma migrate deploy` on an empty database and then the drift check, so a later schema edit cannot drift from the hand written SQL, satisfies **AC-1**
10. [x] Update `prisma/AGENTS.md` and the root `AGENTS.md`: the counter rules and formulas, the lock order, the hand written SQL rule (every CHECK and any unmanaged index lives in a migration, with a comment in the model file), and the table map, satisfies **AC-1**, **AC-12**
11. [x] Spike first: confirm Prisma 7.10.1 accepts the optional composite relation `Refund.allocation` over `(allocationId, paymentId, invoiceId)` (an optional field that shares required columns with the `payment` and `attempt` relations), that `connect` and `disconnect` do not null the shared columns, and that the drift check stays clean. If Prisma refuses, declare that foreign key as hand written SQL excluded from the drift check (as the plan once allowed for partial indexes), record it in `prisma/AGENTS.md`, and let the smoke test use the unchecked input. Then add migration `refund_integrity` in this order: (a) unique `(id, payment_id, invoice_id)` on allocations, (b) nullable `refunds.allocation_id`, (c) backfill it from the one allocation of the same `(payment_id, invoice_id)` where `allocation_reversed_minor > 0` (exact, because that pair is unique), (d) the foreign key `refunds_allocation_id_payment_id_invoice_id_fkey` and the index, (e) the CHECKs `refunds_allocation_link_check` and `payment_attempts_refunded_needs_succeeded_check` (a refund with no allocation behind it is an orphan, and failing here is intended), (f) the two triggers, written in plpgsql, raising 23514 with the constraint names above, satisfies **AC-6**, **AC-7**, **AC-13**
12. [x] Update `assertCountersConsistent`: sum reversals per `allocation_id`, and add the refund to credit note rules (one note per succeeded allocation refund, none for any other), satisfies **AC-12**, **AC-13**
13. [x] Extend `test/dataModel.e2e-spec.ts`: the new constraint cases, both trigger cases and the `pg_trigger` catalog check, the two new CHECKs in `rowChecks` (so "covers every CHECK" still passes), the missing credit note drift case, and one smoke test that creates the whole chain through the Prisma client with `connect`, satisfies **AC-6**, **AC-7**, **AC-12**, **AC-13**
14. [x] Update `prisma/AGENTS.md` and root `AGENTS.md`: the lock mode `FOR NO KEY UPDATE` with the allocation in the order, the key column rule and the provider id exception, the new link and trigger, and the counter formula for `allocations.reversed_minor`, satisfies **AC-13**
15. [x] Review follow ups, code only: list the new key, CHECKs and triggers in the header comment of `refund.prisma`, `paymentAttempt.prisma`, `creditNote.prisma` and `allocation.prisma` (the rule in `prisma/AGENTS.md`), and make the helper orphan test in `test/dataModel.e2e-spec.ts` restore `refunds_allocation_link_check` even when `createRefund` throws, satisfies **AC-13**

## Consequences

**Positive**:
- Every "Done when" rule of row 3 is proved at the database level, so a bug in any later service fails a test instead of corrupting money.
- Later rows only add services and screens. Additive columns are fine later. A change to a rule or relationship above routes back through `/architect`.
- Credit notes give refunds a proper accounting trail, and the invoice balance stays explainable (total, credited, allocated).
- Customer, branch, currency and amount mismatches cannot exist, so staff scoping, ownership checks and refund limits rest on one source of truth.
- The counter helper gives rows 9, 19 and 21 a ready made check that their money logic keeps every counter correct.

**Negative / tradeoffs**:
- Stored counters are derived values and can drift if a service forgets one. The helper, the fixed lock order and the CHECKs are the defence.
- CHECK constraints and composite keys are hand written SQL or unusual Prisma relations. Partial indexes may need the preview feature or the same treatment. Every later migration must be reviewed so Prisma does not drop them (the drift check guards it).
- Credit notes were not in the scope list. They add a table, a number sequence and extra writes at refund success, in a two day budget. If time runs short, drop the `credit_notes` rows first and keep `credited_minor`, so the balance rules still hold.
- 22 tables, four migrations and many composite keys make a large first change to review, and a deliberately strict model: a bug in a service shows up as a database error, which is the intent.
- The refund reservation rules (three counters at creation, undone on failure) and the success rule are more logic for rows 9 and 21 than a simple running total.
- A failed payment blocks a new payment for the same invoice until it is retried or cancelled.
- A refund marked `failed` that the provider later completes cannot be corrected in its row, because `failed` is final, and its reservation is already released. Until an admin reviews the flagged event, the same money could be refunded a second time. The released money belongs to the payment's allocation, so row 21 refuses any new refund on the whole payment (not only the attempt) while a flagged late success is unreviewed. The counters still equal their formulas in that case, because the helper sums refund rows, but they no longer match reality: money left that the counters do not count, and the helper cannot see it. If a second refund already went out, recording the late one would break `refunded_minor <= amount_minor`, so the database cannot record a real over refund, and that case is recovered outside the system. Marking `failed` only on a definitive provider answer keeps all of this rare.
- Two triggers (a credit note only for a `succeeded` refund, and a refund status that is final once it leaves `pending`) are hand written SQL that neither Prisma nor the drift check can see. A catalog test and a behaviour test prove them, and a later migration must not drop them.

**Neutral**:
- `gateway` is the column name for what spec 0001 calls the provider.
- Seeds for permissions, the admin user and demo customers and invoices stay with rows 10, 6 and 7.
- Payments pay the full remaining balance only, so there is no `partially_paid` status. Partial payments would be a new spec.

## Follow-up

- [ ] Update scope row 3 (credit notes and `idempotency_keys` are new entities), row 21 (a refund issues a credit note and uses the reservation lifecycle above), row 7 (invoice number generator, and `total_minor` equals the sum of item amounts in one transaction, with a test), row 10 (owns the permission key list and the role matrix), and rows 9, 19 and 21 (call the counter helper in their tests).
- [ ] Add a note to spec 0001 that this spec refines rule 11 (the lock stays, in a fixed order, and a counter CHECK now also enforces the limit) and rule 12 (idempotency lives in `idempotency_keys`, not on `payments`).
- [ ] Row 17 must treat Razorpay and Cashfree as eligible only for INR invoices (the `Currency` enum allows USD), record the check in `routing_snapshot`, and return 503 when no gateway is eligible.
- [ ] Row 20 (reconciliation) may add columns such as `last_reconciled_at` to `payment_attempts`. That is additive and needs no new decision.
- [ ] Row 13 extends `AuditAction` for security and payment events. This spec only changes `audit_logs.created_at`.
- [ ] The first admin and demo data seed entry point (`node dist/seed.js`) stays with spec 0001 rule 22 and should call `seedReferenceData`.
- [ ] Row 21 must handle the known limitations: a provider reversing a succeeded refund, and disputes or chargebacks, are flagged for manual review and not modelled.
- [ ] Row 21 must handle a late success. Store the event as in the lifecycle above (outcome `failed`, `processing_error` `late_refund_success`, `processed_at` set) and show it beside the payment and its refunds. Refuse a new refund on the whole payment, found through the event's `refund_id` to `refunds.payment_id`, while a flagged event has no review. Row 21 adds the review marker (for example `payment_events.reviewed_at`, additive, no new decision), the same way row 20 may add `last_reconciled_at`. An admin resolves a flag in one of two ways: "no money moved" (set the review marker only), or "record late refund" (insert a new refund through the normal lifecycle, issue its credit note and move the counters, with `provider_refund_id` null because the failed row may already hold that id and the unique key would reject a second use; link it to the event through the audit row).
- [ ] Row 21 must also show unmatched refund events (outcome `unmatched`, no `refund_id`) in the review list, because a late success that cannot be matched escapes the payment wide refusal.
- [ ] Row 21 maps the failure events of each gateway to "definitive failure" (for example Stripe refund status `failed` or `canceled`, Razorpay `refund.failed`, Cashfree `CANCELLED`) and checks the names against the gateway docs before it builds.
- [ ] Left from the second review (`docs/reviews/2026-12-04-master-pass-2.md`), none blocks a build: the credit note trigger reports a null or missing `refund_id` as 23514 instead of 23503 or 23502 (add `IF NOT FOUND`, which needs a migration), the helper branch "a note exists that should not" has no test, and the Prisma smoke test does not cover `disconnect`. Optionally add a catalog check that every CHECK the spec expects exists.
- [ ] Left from the first review (`docs/reviews/2026-12-04-master.md`), none blocks a build: single row invoice CHECKs (a `void` invoice holds no money, status matches the counters), tying a webhook event's gateway and refund to its attempt and payment, and the nits (a pairing CHECK for billing country, `>= 0` CHECKs on `failed_login_count`, `consecutive_failures` and outbox `attempts`, a `revoked_at` and `revoked_reason` pairing). Decide in `/architect` when a later row needs them.

## Rationale

Reasoning and options: see [rationale.md](rationale.md).
