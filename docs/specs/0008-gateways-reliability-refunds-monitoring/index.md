# 0008. Cashfree, routing, background work, retries, reconciliation, refunds and admin monitoring

**Date**: 2026-12-06
**Status**: Proposed

## Summary

This umbrella designs scope rows 16 to 22 as one slice. It adds a third gateway (Cashfree), replaces the temporary gateway pick with weighted routing an admin controls, moves retryable work onto a Postgres outbox with a scheduled worker, adds safe retries, reconciliation against the provider, refunds, and an admin monitoring view. Specs 0001 to 0007 already fix the tables (`outbox_events`, `gateway_health`, `refunds`, `credit_notes`), the webhook processing and the adapter seam, so this spec adds rules, not tables. Rows 23 to 26 (test matrix, Docker and CI, documentation, handover) are closing work with no design decision and are built straight from the scope.

## Structure

| Part | Row | What it decides |
| --- | --- | --- |
| A. Cashfree gateway | 16 | hosted payment link adapter, signed webhook, INR only |
| B. Gateway configuration and weighted routing | 17 | admin API, weights, health, `chooseGateway` body |
| C. Background processing and outbox | 18 | outbox rows, worker loop, retries, dead letters, what runs in the background |
| D. Retry and multiple attempts | 19 | retry rule, pending attempt reconcile first, double success |
| E. Reconciliation | 20 | provider status fetch, scheduled and manual runs |
| F. Refunds | 21 | create, adapter refund, webhook confirm, allocation reversal, credit note |
| G. Admin payment monitoring | 22 | admin list reuse, event history, gateway health view, reconcile button |

## Decisions made in the design conversation

- **Background work**: a Postgres outbox plus a scheduled poller (`@nestjs/schedule`, `FOR UPDATE SKIP LOCKED`), no BullMQ. One worker loop, no second source of truth.
- **Routing**: weighted random among enabled, healthy INR gateways. Anything not INR is always Stripe. The weight and the reason are stored on each attempt.
- **Refunds**: full or partial, of a succeeded attempt, by staff or admin.
- **Reconciliation**: a scheduled job re-fetches stale pending attempts from the provider, plus a manual run on one payment.

## Requirements

### A. Cashfree gateway (row 16)

- **A-AC-1**: A `CashfreeAdapter` in `src/modules/gateways/adapters/cashfree/` implements `GatewayAdapter`. It uses Cashfree's Payment Links API over `fetch` (no new SDK, so the restricted import rule needs no change) with `x-client-id`, `x-client-secret` and `x-api-version`. It exists only when `CASHFREE_CLIENT_ID` and `CASHFREE_CLIENT_SECRET` are set. `CASHFREE_ENV` (`sandbox` default, `production`) picks the base address.
- **A-AC-2**: `createCheckout` creates a link with `link_id` equal to our attempt id (Cashfree rejects a repeated `link_id`, which is the idempotency), `link_amount` in rupees as a decimal string made from the paise integer without floating point, `link_currency` `INR`, `link_purpose` `Invoice <number>`, `link_partial_payments` false, `link_expiry_time` from `input.expiresAtSeconds` as ISO 8601, `link_meta.return_url` the status page, and `link_notes` carrying `payment_id`, `attempt_id`, `invoice_id`. A duplicate `link_id` answer is handled by fetching that link. The `link_url` is saved as `checkout_data.url` and `link_id` as `provider_reference`. Non INR is refused.
- **A-AC-3**: `POST /api/v1/webhooks/cashfree` is `@Public()` and `@SkipThrottle()`. The signature is `x-webhook-signature` equal to the base64 HMAC SHA256 of `x-webhook-timestamp` plus the raw body, with the client secret, compared in constant time; a timestamp more than 5 minutes from `Clock` is refused. No secret means fail closed. The dedupe key is the SHA 256 of the raw body. `PAYMENT_LINK_EVENT` with `link_status` `PAID` and `link_amount_paid` is `payment_succeeded` with `amountMinor` from `link_amount_paid` converted to paise; `EXPIRED` is `payment_expired`; `CANCELLED` is `payment_failed`; `PARTIALLY_PAID` and others are `ignored`.
- **A-AC-4**: Everything after verification is the shared processing, unchanged. The checkout address allow list in the frontend gains the Cashfree link host (`https://payments.cashfree.com/` and the sandbox host `https://payments-test.cashfree.com/`).

### B. Gateway configuration and weighted routing (row 17)

- **B-AC-1**: `PUT /api/v1/gateways/:gateway` (`gateways.manage`) with `{ enabled, weight }` (integer 0 to 100). An enabled gateway needs a weight above 0, a disabled one is stored with weight 0 (the database CHECK is the backstop). Enabling a gateway with no adapter in this deployment answers `422 UNPROCESSABLE`. Disabling the last enabled gateway answers 422. Every change writes an `UPDATE gateway_config` audit row with `updated_by_id` set. `GET /gateways` also returns each gateway's health (status, consecutive failures, last error code, last success and failure times) and `available` (adapter present).
- **B-AC-2**: `chooseGateway` is replaced by weighted routing. Eligible gateways are those that are enabled, have an adapter, are not `DOWN`, and support the invoice currency (Stripe both, Razorpay and Cashfree INR only). A non INR invoice is always Stripe, and only the server's own invoice currency is used (a country sent by the browser is ignored). Among eligible INR gateways one is picked by weight using an injectable `Random` so a test is deterministic. With no eligible gateway the answer is `503 SERVICE_UNAVAILABLE`. The routing snapshot stores `{ gateway, reason: 'weighted', weights: { stripe, razorpay, cashfree }, roll }`.
- **B-AC-3**: Health is recorded after every call that creates a payment: success sets `last_success_at`, `consecutive_failures` 0 and `HEALTHY`; a timeout or provider error adds one failure and sets `last_failure_at` and the error code; 3 failures in a row is `DEGRADED`, 5 is `DOWN`. A `DOWN` gateway is skipped for new attempts until 60 seconds have passed since its last failure, then the next attempt goes through as a probe: a success sets it `HEALTHY`, a failure restarts the wait. An admin saving the gateway settings also sets it `HEALTHY`, and a reconcile that gets an answer from it does the same (it never clears the failure count of a gateway that is not down). Failed reconcile or refund calls are not counted. Health writes are one conditional SQL statement each and are never inside the payment transaction.
- **B-AC-4**: The spread follows the weights: a test with 10,000 seeded rolls lands within 3 percent of the weights. A disabled gateway never gets a new attempt.

### C. Background processing and outbox (row 18)

- **C-AC-1**: `OutboxService.enqueue(tx, { type, aggregateType, aggregateId, payload })` inserts an `outbox_events` row inside the caller's transaction (so a commit and its job are one unit) and copies the request id. Money in a payload is a decimal string.
- **C-AC-2**: An `OutboxWorker` runs every `OUTBOX_POLL_SECONDS` (default 5) from a plain `setInterval`, so no new dependency is needed. It claims up to `OUTBOX_BATCH` (default 10) pending rows whose `available_at` is due with `FOR UPDATE SKIP LOCKED`, runs the handler for the row's `type` outside the claim transaction, then marks the row `sent`. A handler failure adds 1 to `attempts`, stores a short error code (never a payload or secret) and sets `available_at` to `Clock` now plus an exponential delay (30 seconds doubling, capped at 15 minutes). After `OUTBOX_MAX_ATTEMPTS` (default 8) the row is `dead` and a warn log carries its id. A claim pushes the row's `available_at` forward in the same statement (a lease) by `OUTBOX_BATCH` times `GATEWAY_TIMEOUT_MS` times 2, at least 5 minutes, so a worker that dies mid job loses nothing: the row comes due again. The worker is off when `OUTBOX_WORKER_ENABLED=false` (tests drive it by calling `runOnce()`).
- **C-AC-3**: Handlers are idempotent: running one twice for the same row changes nothing the second time. The handlers in this slice are `payment.reconcile` (E) and `refund.create` (F). Account mail is **not** moved to the outbox (a change made during the build): a mail token is stored only as a hash, so putting the raw token in an outbox row would store a secret in plain text. Mail stays fire and forget as in spec 0007, and `gateway.health` is not queued either.
- **C-AC-4**: The webhook route stays store and process in one transaction (spec 0006), because it already cannot lose an event (a failure rolls back and the provider retries). The outbox carries the work that happens after the provider call, which is what could be lost between a commit and a job.
- **C-AC-5**: Dead rows are visible to admin in the monitoring view (G) with their type, aggregate, attempts and error code, and an admin can requeue one (`POST /api/v1/outbox/:id/requeue`, `gateways.manage`, with one audit row), which sets it `pending` with `attempts` 0. The list route needs `gateways.manage` too, because jobs of every branch show there.

### D. Retry and multiple attempts (row 19)

- **D-AC-1**: `POST /payments` for an invoice whose live payment is `failed` adds the next attempt on that payment (already built in spec 0006) and now picks the gateway with the row 17 routing, so a retry may use another gateway.
- **D-AC-2**: A retry never starts on top of a pending attempt whose checkout page has expired: that attempt is reconciled first (E). While the page is still open the customer is simply given the same page again, as before. If the provider says it is paid, the payment is marked paid and the request answers `409 INVOICE_NOT_PAYABLE`. If the provider says it is expired or failed, the attempt is closed and the retry goes ahead. If the provider cannot be reached, the answer is `503 SERVICE_UNAVAILABLE` and nothing changes. The one live payment and one attempt in flight database rules stay the backstop.
- **D-AC-3**: Two attempts that both succeed are both recorded as `succeeded`, collected and excess counters add up, only up to the amount due is allocated (spec 0006 child 0003 AC-7), and the excess shows as an `excess` amount in the payment list and the review, ready for a refund (F).
- **D-AC-4**: Frontend: the failed payment page shows a "Try again" button that posts the same Pay server action with a new idempotency key, instead of a link.

### E. Reconciliation (row 20)

- **E-AC-1**: `GatewayAdapter.fetchStatus(attempt)` returns `{ kind: 'paid' | 'pending' | 'expired' | 'failed', amountMinor, currency, providerReference }` from the provider (Stripe session retrieve, Razorpay and Cashfree link fetch).
- **E-AC-2**: `ReconcileService.reconcileAttempt(attemptId)` fetches the provider status outside any transaction, builds the same `GatewayEvent` the webhook would have, and runs it through the shared `PaymentProcessingService` with a dedupe key `reconcile:<attemptId>:<kind>`, so repeating it changes nothing and a late real webhook for the same fact is a normal duplicate state. Amount and currency are checked as for a webhook. An answer from a `DOWN` gateway lifts it (see B-AC-3); a provider failure here is not counted toward health.
- **E-AC-3**: `POST /api/v1/payments/:id/reconcile` (`payments.reconcile`, scope applied, out of scope 404) reconciles the newest in flight attempt of the payment and answers the new status. A scheduled outbox producer, every `RECONCILE_INTERVAL_MINUTES` (default 5), enqueues `payment.reconcile` for attempts `pending` for longer than `RECONCILE_STALE_MINUTES` (default 35, past Stripe's 30 minute expiry) at most one queued row per attempt. An attempt left `created` has no provider reference to look up, so it is not queued: the next payment request finishes it (spec 0006 child 0002 AC-4), and a manual reconcile on it answers `no_reference`.
- **E-AC-4**: Every state change it makes is audited like a webhook change, with the actor `reconcile` for the scheduled run and `user:<id>` for a manual one.

### F. Refunds (row 21)

- **F-AC-1**: `POST /api/v1/refunds` (`refunds.create`, `@IdempotentRoute()`) with `{ paymentId, attemptId, amount (minor integer), reason (customer_request | excess_collection | other) }`. It checks the payment is in the caller's scope (else 404), the attempt is `succeeded` and belongs to the payment, and `amount` is positive and at most the attempt's `amount` minus its `refunded_minor`. Everything is under the lock order invoice, payment, allocation, attempt, refund. A refund of an attempt's amount over what is still refundable answers `422 REFUND_EXCEEDS_REFUNDABLE`.
- **F-AC-2**: The refund row is inserted `pending` and the reason decides its kind, because the database allows one part only per refund: `EXCESS_COLLECTION` takes the whole amount from the payment's excess (`excess_portion_minor`, at most the unrefunded excess, no allocation), any other reason reverses part of the payment's allocation (`allocation_reversed_minor`, at most what is not yet reversed, linked to that allocation). The amount is also at most the attempt's amount minus its `refunded_minor`. `payments.refunded_minor`, `payment_attempts.refunded_minor`, the allocation's `reversed_minor` and the payment's `excess_minor` move at creation, so two parallel refunds cannot exceed the cap. A `refund.create` outbox row is enqueued in the same transaction, and the request's idempotency key is stored with it (scope `refunds.create`).
- **F-AC-3**: The `refund.create` handler calls the adapter (`createRefund`, with our refund id as the provider's idempotency key where the provider supports one) outside any transaction, saves `provider_refund_id`, and leaves the refund `pending`. A provider refusal marks it `failed` with a `failure_code`, gives the counters back and reverses nothing. Stripe uses the refunds API on the payment intent of the session, Razorpay the payment of the link, Cashfree the order of the link.
- **F-AC-4**: A refund becomes `succeeded` only from a verified provider event (`charge.refunded` or `refund.updated` for Stripe, `refund.processed` for Razorpay, `REFUND_STATUS_WEBHOOK` for Cashfree) or from reconcile, in one transaction: status `succeeded`, `completed_at`, the allocation `reversed_minor` and `invoices.allocated_minor` down by `allocation_reversed_minor`, `invoices.credited_minor` up by the same, a `credit_note` for the reversed part (none for an excess only refund), and the invoice `credited` when its credit equals its total. The invoice never reopens: a refund moves the same amount from allocated to credited, so what is still owed does not rise (prisma/AGENTS.md). The database triggers (`refunds_status_final`, `credit_notes_refund_succeeded`) and the CHECKs are the backstop and `assertCountersConsistent` passes.
- **F-AC-5**: `GET /api/v1/refunds` (`payments.read`, scope applied, paginated, `paymentId` and `status` filters) lists refunds. Staff review (spec 0007 child 0003) now shows real refund totals. No screen is added in this row beyond a refund form on the staff review page (G).

### G. Admin payment monitoring (row 22)

- **G-AC-1**: `/admin/payments` reuses the payment list API and the staff table with every branch, an extra `gateway` filter and a `branch` filter, and links to `/admin/payments/[id]`, which shows the same review as staff plus a Reconcile button (`POST /payments/:id/reconcile`) and a refund form (F) for succeeded attempts.
- **G-AC-2**: `/admin` becomes a thin dashboard: counts of payments by status for the last 7 days, gateway health cards (status, failures, last error), the 10 most recent failed attempts with their failure code in words, and a dead outbox count with a link to requeue. It uses `GET /api/v1/admin/overview` (`gateways.manage`) which returns exactly these numbers and rows.
- **G-AC-3**: `/admin/gateways` lists the gateways with health and lets an admin change `enabled` and `weight` (B-AC-1), with a plain form that works without JavaScript.
- **G-AC-4**: Every admin page calls `requireUser({ roles: ['admin'] })`.

### Cross cutting

- **X-AC-1**: Every new money or state write is audited in its transaction and no audit row or log line carries a secret, token, key or email address. Every new route states its protection (the route scan test from spec 0006 child 0004 stays green).
- **X-AC-2**: New error codes: `REFUND_EXCEEDS_REFUNDABLE` (422), `GATEWAY_UNAVAILABLE` is not added (503 `SERVICE_UNAVAILABLE` is reused).

## Decision

**Chosen option**: Option 2, one umbrella for rows 16 to 22, built in the order below, with the closing rows 23 to 26 built straight from the scope.

**Implementation skills**: `nestjs-production` (`nestjs/agent-skills`, `.claude/skills/nestjs-production/`) · `prisma-client-api` (`prisma/skills`, `.claude/skills/prisma-client-api/`) · `openapi-swagger-nestjs` (`davidcastagnetoa/skills`, `.claude/skills/openapi-swagger-nestjs/`) · `stripe-best-practices` (`stripe/ai`, `.claude/skills/stripe-best-practices/`, for the Stripe refund and status calls)

## Cross part contract

**New configuration**: `CASHFREE_CLIENT_ID`, `CASHFREE_CLIENT_SECRET`, `CASHFREE_ENV` (default `sandbox`); `OUTBOX_WORKER_ENABLED` (default `true`), `OUTBOX_POLL_SECONDS` (5), `OUTBOX_BATCH` (10), `OUTBOX_MAX_ATTEMPTS` (8); `RECONCILE_INTERVAL_MINUTES` (5), `RECONCILE_STALE_MINUTES` (35).

**Interface changes**: `GatewayAdapter` gains `fetchStatus` and `createRefund`. `chooseGateway` becomes `RoutingService.pick(currency)`. `MailService` is called from an outbox handler.

## Build plan

Ordered Tracer Bullet: the shared reliability pieces first, then the features that use them.

1. Backend: Cashfree adapter, webhook route, config, tests; frontend allow list, satisfies **A-AC-1** to **A-AC-4**
2. Backend: health recording, `RoutingService`, `PUT /gateways/:gateway`, health in `GET /gateways`, tests, satisfies **B-AC-1** to **B-AC-4**
3. Backend: `OutboxService`, `OutboxWorker`, mail handler, requeue route, tests, satisfies **C-AC-1** to **C-AC-5**
4. Backend: `fetchStatus` on the three adapters, `ReconcileService`, route and scheduled producer, tests, satisfies **E-AC-1** to **E-AC-4**
5. Backend and frontend: retry reconcile first and the Try again button, double success listing, tests, satisfies **D-AC-1** to **D-AC-4**
6. Backend: refunds create, adapter refunds, event handling for refunds, list route, tests, satisfies **F-AC-1** to **F-AC-5**
7. Backend and frontend: admin overview route, `/admin`, `/admin/payments`, `/admin/payments/[id]`, `/admin/gateways`, satisfies **G-AC-1** to **G-AC-4**
8. Rows 23 to 26 from the scope: scenario matrix test, Docker and CI, documentation and report, quality review and handover

## Consequences

**Positive**: money moves only through one processing path (webhook, reconcile and refund events all use it); a crash between a commit and a job loses nothing; an admin controls traffic without a deploy.

**Negative / tradeoffs**: a Postgres poller adds up to the poll interval of delay and polls when idle; Cashfree and Razorpay field names are written from documentation and need a real sandbox check; weights are random, so short runs differ from the weights; mail is delayed by the poll interval.

**Neutral**: no table is added. One migration is not needed because every status and counter already exists.

## Follow-up

- [ ] Check Cashfree and Razorpay field names and refund calls against their sandboxes.
- [ ] A refund screen for customers, and automatic refund of excess collections.
- [ ] Move the worker to its own process if load needs it.

## Rationale

The full reasoning is in [rationale.md](rationale.md).
