# 0003. Verified webhook to invoice allocation (scope row 9)

## Summary

Stripe tells the backend what happened to a payment through a signed notice (a webhook). The backend checks the signature on the exact bytes it received, stores the notice once, and in one database transaction updates the attempt and payment and allocates the money to the invoice. Repeated, late or out of order notices never double count, and an allocation can never exceed what is owed. The customer's status page asks the backend until it says the payment is confirmed.

## Requirements

**User stories**:
- As a customer, I want my invoice marked paid once Stripe confirms my payment, and not before.
- As staff, I want a repeated or late Stripe notice never to change money wrongly.
- As a developer, I want a notice that fails halfway to be retried by Stripe and never lost.

**Acceptance criteria**:
- **AC-1**: `POST /api/v1/webhooks/stripe` is `@Public()` and `@SkipThrottle()`, reads the raw request bytes (`req.rawBody`, already enabled in `src/main.ts` and `test/app.ts` and covered by `test/rawBody.e2e-spec.ts`), and checks the `stripe-signature` header with the adapter's `verifyWebhook` (Stripe `constructEvent`). A missing, wrong or stale signature answers `400 WEBHOOK_SIGNATURE_INVALID`, stores nothing and changes nothing.
- **AC-2**: A verified event is stored in `payment_events` with `(gateway, dedupe_key)` unique, where `dedupe_key` is Stripe's `event.id`. A second delivery of the same event answers 200 and changes nothing.
- **AC-3**: Storing the event and processing it happen in one transaction (this amends spec 0002's lock section, see the umbrella): the event row is inserted with null ids, invoice, payment and attempt are locked in that order, then the ids are filled. If processing throws, the transaction rolls back (no event row remains), the route answers 500, and Stripe's retry processes it normally. The reply is 2xx only after the commit.
- **AC-4**: `checkout.session.completed` with `payment_status = paid`, and `checkout.session.async_payment_succeeded`, mark the matching attempt `succeeded`, the payment `paid` with `collected_minor` increased by the attempt amount (the amount Stripe reports must equal it, AC-8), create one allocation row for the invoice, increase `invoices.allocated_minor`, and set the invoice `paid` when `allocated + credited = total`. All counters pass `assertCountersConsistent`.
- **AC-5**: The allocation amount is `min(collected, outstanding)` where outstanding is read under the invoice lock. Any remainder is stored in `payments.excess_minor`. An allocation never makes `allocated + credited` exceed `total` (the database CHECK is the backstop). When outstanding is 0, or the invoice is void, no allocation row is written (amounts must be positive) and the whole amount is excess.
- **AC-6**: `checkout.session.completed` with `payment_status = unpaid` (a delayed payment method) changes nothing and records outcome `duplicate_state`. `checkout.session.async_payment_failed` and `checkout.session.expired` mark an in flight attempt `failed` with `failure_code` `payment_failed` or `expired`, and the payment `failed` when no attempt is left in flight.
- **AC-7**: Late and out of order events are safe. A success for a `failed` payment recovers it to `paid` and allocates as in AC-4 and AC-5. A failure or expiry arriving after a success, or for an attempt that is no longer in flight, changes nothing (outcome `stale`). A second success for a payment that is already `paid` marks that attempt `succeeded`, adds its amount to both `collected_minor` and `excess_minor` (so counters still equal the sum of succeeded attempts, as spec 0002 step 2 says), allocates nothing, records outcome `applied`, and writes a warning log carrying the payment id (a refund row handles it later).
- **AC-8**: An event whose session id matches no attempt is stored with outcome `unmatched` and answers 200 with no state change. The attempt is found by `metadata.attempt_id` first (our own id), then by `provider_reference` equal to the session id. An event whose amount or currency differs from the attempt's is stored with outcome `failed` and `processing_error` `amount_mismatch`, answers 200, changes no state and logs an error with the ids and codes only. Any other Stripe event type is stored with outcome `duplicate_state` (nothing to apply).
- **AC-9**: Each processed event writes `processed_at`, `outcome` (only the existing `PaymentEventOutcome` values, no schema change), and the matched `payment_id` and `attempt_id`. The state change writes one audit row through `recordInTransaction` (added in row 8). Structured log lines carry the event type, outcome and ids, never the payload.
- **AC-10**: `GET /api/v1/payments/:id` returns the payment status, amount, the invoice number and status, the invoice outstanding, and the latest attempt's status and `failure_code`, for the owner only (others get 404, staff and admin 403 until row 10). The frontend page `/payments/[id]` is server rendered and shows the confirmed status, never reading the result from the address bar: paid ("Payment received"), failed (a message and a "Try again" link back to the invoice), or pending ("Waiting for confirmation"). A small client component calls `router.refresh()` every 2 seconds for the first 60 seconds, then every 10 seconds up to 10 minutes, and stops on paid or failed; after 60 seconds it shows "Still processing, this can take a few minutes" with a refresh link. There is no new `/api` route: only the Next server talks to the backend, so `proxy.ts` token refresh and its redirects keep working. Without JavaScript the page is the same server rendered status with a refresh link.
- **AC-11**: Tests sign payloads with Stripe's real algorithm and a test secret (`stripe.webhooks.generateTestHeaderString`), cover each case above, and one test proves the route receives the exact raw bytes (a body with unusual spacing still verifies).

## Decision

**Chosen option**: Option 1, Checkout events (completed, async succeeded, async failed, expired), store and process in one transaction.

**Implementation skills**: `stripe-best-practices` (`stripe/ai`, `.claude/skills/stripe-best-practices/`) · `prisma-client-api` (`prisma/skills`, `.claude/skills/prisma-client-api/`)

Rejected: PaymentIntent events (they fit the embedded Payment Element, which child 0002 did not choose); storing first and processing later through the outbox (the outbox row arrives with a later row, spec 0001 rule 9 says store and process together until then); changing nothing on a late success (a customer who really paid would stay unpaid until someone acts).

## Feature design

**Data model sketch**: no change. Uses `payment_events`, `payment_attempts`, `payments`, `allocations`, `invoices` from spec 0002.

**State transitions**: attempt `pending` to `succeeded` or `failed`; payment `pending` or `failed` to `paid`; payment `pending` to `failed` when no attempt is in flight; invoice `open` to `paid` when fully allocated.

**API surface**:

| Endpoint | Method | Key inputs | Key outputs | Auth | Key errors |
| --- | --- | --- | --- | --- | --- |
| `/api/v1/webhooks/stripe` | POST | raw body, `stripe-signature` header | 200 empty envelope | none, signature is the guard | 400 `WEBHOOK_SIGNATURE_INVALID`, 500 (retry) |
| `/api/v1/payments/:id` | GET | `id` uuid | status, amount, invoice summary, latest attempt | bearer, customer | 401, 403, 404 |

**Value sourcing**:

| Action | Value produced or displayed | Source |
| --- | --- | --- |
| Match event | attempt | `payment_attempts` by the event's `metadata.attempt_id` first, then by `gateway = stripe` and `provider_reference = session.id`; if both are present they must name the same attempt |
| Mark paid | `collected_minor` | previous value plus the attempt amount, after checking the event's `amount_total` equals it |
| Mark paid | `completed_at` | `Clock` now; `provider_event_at` from `event.created` |
| Allocate | amount | derived: `min(attempt amount, total - allocated - credited)` read under the invoice lock (0 when void) |
| Allocate | `excess_minor` | previous value plus (attempt amount minus allocation amount) |
| Allocate | invoice `status` | derived: `paid` when `allocated + credited = total` |
| Validate | expected amount and currency | the attempt row (`amount_minor`, `currency`); Stripe's currency is lowercase and compared lowercased |
| Store | `dedupe_key` | `event.id` |
| Status page | the payment shown | the path segment, checked against the caller's scope |
| Status page | "paid", "failed", "pending" | the backend payment status only |

**Key invariants**: an event is applied at most once (unique key); lock order is invoice, payment, allocation, attempt (root rules); no network call and no Redis call inside the transaction; allocation never exceeds the amount due; status comes only from a verified event, never from a redirect or a query string.

**Security model**: the signature is the only guard on the webhook (public, unthrottled, one IP behind a tunnel); nothing is stored before verification passes; the webhook secret is environment only; the status endpoints are customer scoped. Payment data scope: the event payload is stored as JSON but Checkout events carry no card number, and the log lines never print it.

**Configuration required**: `STRIPE_WEBHOOK_SECRET` (umbrella). Local testing uses the Stripe CLI to forward events (manual, not CI).

**Critical test scenarios**:
- Happy path: signed `checkout.session.completed` marks paid, allocates, invoice paid, counters consistent, verifies **AC-4**
- Duplicate: same event twice, second changes nothing, verifies **AC-2**
- Invalid signature: 400 and no row stored, verifies **AC-1**
- Rollback: processing throws (injected), 500, no event row, redelivery succeeds, verifies **AC-3**
- Over allocation: invoice partly paid elsewhere, success is capped and excess recorded, verifies **AC-5**
- Out of order: expiry after success is `stale`; success after failure recovers; a second success marks the attempt succeeded and adds to excess, verifies **AC-7**
- Unmatched and mismatch: 200 and no state change, verifies **AC-8**
- Raw bytes: unusual spacing still verifies, verifies **AC-1**, **AC-11**
- Frontend: status page shows confirmed state, the refresh poll stops on paid or failed, the no JavaScript page works, verifies **AC-10**

## Build plan

1. Backend: confirm the existing raw body setup and its test still cover the webhook route (no new work expected), satisfies **AC-1**, **AC-11**
2. Backend: Stripe adapter `verifyWebhook` and a typed event mapper (only the four Checkout events, others `duplicate_state`), satisfies **AC-1**, **AC-6**, **AC-8**
3. Backend: `webhooks` module and controller (public, unthrottled, no DTO), the store and process transaction, satisfies **AC-1**, **AC-2**, **AC-3**
4. Backend: `PaymentProcessingService` with the locks, success, failure, late, duplicate and mismatch rules, counters and in transaction audit, satisfies **AC-4** to **AC-9**
5. Backend: `GET /payments/:id` and its mapper, scoped to the owner, satisfies **AC-10**
6. Backend: API tests for every scenario above, signed with the real algorithm, plus `assertCountersConsistent`, and regenerate `openapi.json`, satisfies **AC-1** to **AC-9**, **AC-11**
7. Frontend: `/payments/[id]` page (server rendered status, `requireUser()` first, no JavaScript fallback), satisfies **AC-10**
8. Frontend: the `router.refresh()` polling client component with the 2 second, 60 second, then 10 second schedule, stop rules and slow message, with fake timer tests and an axe check, satisfies **AC-10**

## Consequences

**Positive**: money changes only on verified, deduplicated, transactional events; a half failed notice is retried by Stripe instead of lost.

**Negative / tradeoffs**: a customer who pays twice is only detected, logged and kept as excess money until the refund row; a webhook that takes long holds a database transaction open, so processing must stay small and free of network calls.

**Neutral**: the same transaction pattern is reused by Razorpay and Cashfree later; moving to the outbox later changes only step 3.

## Follow-up

- [ ] A staff review list for `unmatched` and `failed` events and for excess money from second payments (row 14 payment search).
