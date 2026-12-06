# 0002. Pay an invoice through Stripe (scope row 8)

## Summary

A customer presses "Pay" on an open invoice. The backend creates one payment and one Stripe attempt for the full outstanding balance, opens a Stripe Checkout Session (Stripe's own hosted page), and gives the customer the page address. The customer pays on Stripe's page. Nothing here decides whether the payment succeeded: only the verified webhook in the next child does.

## Requirements

**User stories**:
- As a customer, I want to pay an open invoice in a few clicks so that I settle what I owe.
- As a customer, I want a double click or a retried request not to charge me twice.
- As a developer, I want every provider call to time out and every outcome to be recorded so that a slow Stripe never leaves a half made payment.

**Acceptance criteria**:
- **AC-1**: `POST /api/v1/payments` with `{ invoiceId }` and an `Idempotency-Key` header creates, in one transaction, one `payments` row (amount equal to the invoice outstanding, currency, customer and branch copied from the invoice, status `pending`) and one `payment_attempts` row (number 1, gateway `stripe`, status `created`), then calls Stripe and answers 201 with the payment id, status, amount and `checkoutUrl`.
- **AC-2**: The amount of a new payment is never taken from the request. It is `total - allocated - credited` of the invoice (0 when void), read under the invoice lock. An invoice that is not `open` or has nothing outstanding answers `409 INVOICE_NOT_PAYABLE`. A retry attempt (AC-4) reuses the payment's own `amount_minor`, because the composite key forces attempt and payment amounts to match.
- **AC-3**: The same key with the same body returns the same payment and `checkoutUrl` (read from the attempt's `checkout_data`) and creates nothing new. The same key with a different body answers `422 IDEMPOTENCY_KEY_REUSED`. A missing or malformed key answers 400 (`IDEMPOTENCY_KEY_REQUIRED`, `IDEMPOTENCY_KEY_INVALID`). A replay while the first call is still waiting on Stripe (attempt still `created`) answers `409 IDEMPOTENCY_KEY_IN_FLIGHT`. A replay of a failed first call answers the same `504 GATEWAY_TIMEOUT` or `502 GATEWAY_ERROR`, derived from the attempt's `failure_code`. A different key that reuses a live payment still writes its own idempotency row pointing at it.
- **AC-4**: A different key for an invoice that already has a live `pending` payment returns that payment (and its `checkoutUrl` while the session is open), creating nothing. If the live payment is `failed`, a new attempt (next `attempt_number`) is added to that same payment and a new Checkout Session is opened, so a customer whose checkout failed or expired can try again. If the live attempt is still `created` and older than `GATEWAY_TIMEOUT_MS` (a crash between the Stripe answer and the save), the backend calls Stripe again with the same idempotency key (the attempt id; Stripe returns the same session for 24 hours) and saves the answer, so a payment can never stay stuck in `created`. When the stored session has passed its expiry but its expiry event has not arrived yet, the response carries `checkoutUrl: null` and the frontend sends the customer to `/payments/<id>`.
- **AC-5**: The Stripe call uses our attempt id as Stripe's `Idempotency-Key`, a single line item named `Invoice <number>` with `unit_amount` equal to the payment amount and the invoice currency (lowercase), `mode: payment`, `metadata` carrying `payment_id`, `attempt_id` and `invoice_id`, `client_reference_id` equal to the attempt id, `expires_at` 31 minutes ahead of `Clock` now, in Unix seconds (Stripe's minimum is 30 minutes counted from its own clock, so exactly 30 would sometimes be refused), and success and cancel addresses built from `APP_BASE_URL`. The session id is saved as `provider_reference`, the session url and `expiresAt` in `checkout_data`, the attempt moves to `pending` and `started_at` is set from `Clock`.
- **AC-6**: Only another customer's, or a missing, invoice answers `404 NOT_FOUND` (the scope rule). A staff or admin token answers `403` (stand in `@RequireRole('customer')`, then `payments.create` in row 10).
- **AC-7**: No network call happens inside a database transaction. The payment and attempt are committed first, then Stripe is called, then the result is saved in a second transaction. A Stripe call that exceeds `GATEWAY_TIMEOUT_MS` answers `504 GATEWAY_TIMEOUT`, a Stripe refusal answers `502 GATEWAY_ERROR`, and in both cases the attempt is marked `failed` with a `failure_code` (`timeout` or `provider_error`), the payment becomes `failed` (nothing is in flight), and a repeat of the same key returns that failed state (AC-3), while a new key gets a new attempt (AC-4). This amends spec 0001 rule 17 (see the umbrella): a session URL the customer never saw cannot be paid, so it is not left `pending`. A late success event for such an attempt is still applied (child 0003 AC-7).
- **AC-8**: Frontend: the invoice detail page shows a "Pay" button only for an `open` invoice with outstanding above 0. It posts a server action with a hidden idempotency key (a UUID made when the page renders), and redirects the browser to `checkoutUrl`, or to `/payments/<id>` when `checkoutUrl` is null. A backend error shows an inline message and keeps the page. The form works without JavaScript.
- **AC-9**: The Stripe SDK is imported only in `src/modules/gateways/adapters/stripe/`. A common `GatewayAdapter` interface (create checkout, verify webhook) lives in `src/types`, with a fake adapter for all tests. No test calls Stripe.

## Decision

**Chosen option**: Option 1, Checkout Session on Stripe's hosted page, full balance only.

**Implementation skills**: `stripe-best-practices` (`stripe/ai`, `.claude/skills/stripe-best-practices/`) · `prisma-client-api` (`prisma/skills`, `.claude/skills/prisma-client-api/`)

Rejected: PaymentIntent with the embedded Payment Element (more frontend code and a larger accessibility and security surface for the same result); a customer chosen amount (more edge cases for the one live payment and allocation rules).

## Feature design

**Data model sketch**: no change. Uses `payments`, `payment_attempts`, `idempotency_keys`, `invoices` from spec 0002.

**State transitions**: payment `pending` on create; `failed` when the last attempt fails with none in flight (AC-7); `failed` to `pending` when a new attempt is added (AC-4). Attempt `created` to `pending` once Stripe answers; `created` to `failed` on a provider error. `paid` comes only from the webhook (next child). `cancelled` is set only by an explicit action and nothing in this slice does it.

**API surface**:

| Endpoint | Method | Key inputs | Key outputs | Auth | Key errors |
| --- | --- | --- | --- | --- | --- |
| `/api/v1/payments` | POST | body `invoiceId` uuid (req); header `Idempotency-Key` (req) | paymentId, status, amount `{ amount, currency }`, `checkoutUrl` | bearer, customer | 400, 404, 409 `INVOICE_NOT_PAYABLE`, 422, 502, 504 |

**Value sourcing**:

| Action | Value produced or displayed | Source |
| --- | --- | --- |
| Create payment | amount, currency | derived from the locked invoice row (`total_minor - allocated_minor - credited_minor`, `currency`) |
| Create payment | customer, branch | copied from the invoice (the composite foreign key rejects a mismatch) |
| Create payment | `attempt_number` | highest for the payment plus 1, under the locks (spec 0002) |
| Create payment | gateway and `routing_snapshot` | row 8 fixes `stripe` and records `{ gateway: 'stripe', reason: 'only_gateway' }`; real routing arrives in row 17 |
| Create payment | idempotency record | `idempotency_keys`: user from the session, scope `payments.create`, key from the header, `request_hash` of the canonical body, `expires_at` Clock now plus 24 hours |
| Create attempt | Stripe session id, url, expiry | Stripe's response; expiry is `Clock` now plus 31 minutes passed as `expires_at` (Unix seconds), saved in `checkout_data.expiresAt` |
| Create attempt | success and cancel addresses | `APP_BASE_URL` plus `/payments/<paymentId>` and `/invoices/<invoiceId>?payment=cancelled` |
| Fail an attempt | `failure_code`, `failure_message` | `timeout` or `provider_error` from our helper; Stripe's error code and a short message, never the raw response |
| Frontend | idempotency key | a UUID created when the detail page renders (spec 0001 rule 12) |
| Frontend | `checkoutUrl` redirect | the backend response; must start with `https://checkout.stripe.com/` or the action refuses it; null means go to `/payments/<id>` |

**Key invariants**: at most one live payment per invoice and one attempt in flight per payment (database rules, spec 0002 AC-5); the amount equals the invoice outstanding at creation; the browser never supplies an amount, currency or gateway.

**Security model**: bearer plus service key; customer scope; the Stripe secret key lives only in the environment; the frontend never sees a Stripe key or secret. Payment data compliance: no card data is received, stored or logged (Stripe hosts the page), which keeps the scope at SAQ A style. Log lines carry ids and codes, never emails or session secrets.

**Configuration required**: `STRIPE_SECRET_KEY`, `APP_BASE_URL`, `GATEWAY_TIMEOUT_MS` (umbrella).

**Critical test scenarios**:
- Happy path: create payment on a seeded invoice with the fake adapter, attempt becomes `pending` with a reference and url, verifies **AC-1**, **AC-5**
- Idempotency: same key and body twice returns one payment; same key with another body is 422, verifies **AC-3**
- Concurrency: two parallel creates with different keys give one live payment, verifies **AC-4**
- Stuck attempt: an attempt left `created` past `GATEWAY_TIMEOUT_MS` is completed by the next request with the same Stripe key; a replay during the call is 409 in flight, verifies **AC-3**, **AC-4**
- Failure: fake adapter that hangs gives 504 and a failed attempt, no open transaction during the call, a new key then adds attempt 2, verifies **AC-7**, **AC-4**
- Auth/permission: another customer's invoice 404, staff 403, paid invoice 409, verifies **AC-2**, **AC-6**
- Frontend: Pay button only for payable invoices, hidden key, unsafe redirect target refused, verifies **AC-8**

## Build plan

1. Backend: `GatewayAdapter` interface and types in `src/types`, the provider call helper (hard timeout from `GATEWAY_TIMEOUT_MS`), a fake adapter, and the Biome restricted import for `stripe`, satisfies **AC-7**, **AC-9**
2. Backend: Stripe adapter `createCheckout` (session options in AC-5, Stripe idempotency key, error mapping), satisfies **AC-5**, **AC-7**, **AC-9**
3. Backend: `payments` module: `POST /payments` using `@IdempotentRoute()` and `@IdempotencyKey()`, locks in the fixed order, create or reuse or retry logic, two transaction flow, error codes, satisfies **AC-1** to **AC-4**, **AC-6**, **AC-7**
3a. Backend: add `AuditLogService.recordInTransaction(tx, entries)` (the existing `recordChange` opens its own transaction and cannot join one) and call it for payment and attempt creation, satisfies cross child **AC-3**
4. Backend: API tests (listed above) with the fake adapter, `assertCountersConsistent`, and regenerate `openapi.json`, satisfies **AC-1** to **AC-7**
5. Frontend: `createPayment` server action and the Pay form on invoice detail (hidden key, `checkoutUrl` allow list, no JavaScript path), satisfies **AC-8**
6. Frontend: tests and an axe check, satisfies **AC-8**

## Consequences

**Positive**: card data never reaches your servers; every provider call is bounded and recorded; retry after failure works without a new row's worth of features.

**Negative / tradeoffs**: the customer leaves the site for payment; the retry logic here overlaps the later retry row (19), which will extend it with routing.

**Neutral**: `GatewayAdapter` is the seam Razorpay and Cashfree plug into later (rows 15 and 16).

## Follow-up

- [ ] Add `APP_BASE_URL` and the Stripe settings to production safety checks (refuse to start with Stripe enabled and no key).
