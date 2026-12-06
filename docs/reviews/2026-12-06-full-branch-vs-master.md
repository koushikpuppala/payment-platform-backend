# Review, chore/quality-review-and-handover, 2026-12-06

**Reviewed by**: claude-opus-5-5 (author model not stated in the commits)
**Scope**: 293 files, branch vs master (merge base `375e79c`, 30 commits plus the uncommitted fixes of the earlier review)
**Verdict**: Changes requested

## Summary
The branch builds the whole product on top of the template: email and password sign in with rotating refresh tokens, account recovery, roles and branch scope, invoices, payments through Stripe, Razorpay and Cashfree, signed webhooks, weighted routing with health, an outbox worker, reconcile, refunds and the admin overview. The money core is careful and well tested: one transaction per decision, the documented lock order, counters checked by `assertCountersConsistent`, idempotency keys per user, and every webhook signature fails closed. Typecheck, 432 unit tests and 513 API tests pass in this review. The two problems that matter in production are operational: the webhook routes are still rate limited by the `write` throttler, and a gateway marked `down` has no recovery path that can actually fire. The fixes for the earlier review of the last commit are in place and covered by tests.

## Major

### 🟠 Webhook routes are still limited by the `write` throttler, `src/modules/webhooks/webhook.controller.ts:34`
**Problem**: `@SkipThrottle()` with no argument skips only the throttler named `default` (installed `@nestjs/throttler` 6.8.0: `SkipThrottle = (skip = { default: true })`). The `write` throttler (`THROTTLE_WRITE_LIMIT`, 30 per minute) skips only read methods, so every `POST /webhooks/*` is still counted. The auth routes already show the right form, `@SkipThrottle({ write: true })`, so this looks like an oversight. Webhook calls carry no service key, so `createTrustedContextMiddleware` counts them under the socket address. Behind a load balancer or reverse proxy (with `TRUST_PROXY` left unset, as the docs require) that is one address for every untrusted caller.
**Why it matters**: A burst of more than 30 provider events a minute (a batch of refunds, a sale, Stripe redelivering a backlog) gets 429. Behind a proxy, anyone on the internet can spend that shared bucket with 30 cheap POSTs a minute to any route and keep payment confirmations out. Providers retry, and reconcile catches up after 35 minutes, so nothing is lost, but customers who paid see a pending invoice and staff see stale state. Spec 0008 A-AC-3 says the route is unthrottled, and the route documentation says `unthrottled: true`.
**Suggested fix**: Use `@SkipThrottle({ default: true, write: true })` on the three webhook handlers (or on the controller). Add an API test that sends more than `THROTTLE_WRITE_LIMIT` signed webhooks with throttling on and expects no 429.

### 🟠 A gateway marked `down` never comes back in practice, `src/modules/gateways/routing.service.ts:41`
**Problem**: Five creation failures in a row set a gateway `down`, and routing then never gives it a new attempt. The only thing that lifts `down` is `recordRecovery`, called when reconcile gets an answer for an attempt on that gateway (`reconcile.service.ts:87`). The failures that caused `down` leave attempts `failed` with no provider reference, so nothing on them is reconciled. Once the few attempts that were already pending are settled, the gateway stays `down` for good. `PUT /gateways/:gateway` does not reset health, and no other code writes `gateway_health`. A short outage (five timeouts in a few seconds at busy time) is enough. `docs/guides/gateways.md:28` says "skipped for new attempts until a success", which cannot happen. The test at `test/gatewayRouting.e2e-spec.ts:145` is named "a success recovers it" but never shows a recovery: it switches Stripe on instead.
**Why it matters**: A provider can drop out of routing permanently after a blip. If it was the only enabled INR gateway, every INR payment answers 503 until someone edits the database by hand. That is an outage of the money path with no runbook.
**Suggested fix**: Give `down` a way out that does not depend on traffic. For example, treat `down` as eligible again once `last_failure_at` is older than a cool off (a half open probe: the next attempt goes through, and its success resets health), and also reset health when an admin saves the gateway config. Update B-AC-3, `gateways.md` and the test name, and add a test that a `down` gateway is routed to again after the cool off.

## Minor

### 🟡 The Stripe refund relies only on the 24 hour idempotency key, `src/modules/gateways/adapters/stripe/stripe.adapter.ts:85`
**Problem**: Razorpay and Cashfree now look up an existing refund before creating one. Stripe relies on `idempotencyKey: refund-<id>`, which Stripe keeps for 24 hours. `OutboxService.requeue` has no age limit. A refund job that went dead while Stripe was unreachable, and is requeued more than a day later, can create a second refund if the first call did reach Stripe.
**Why it matters**: Rare, but it ends in a double refund.
**Suggested fix**: Before creating, list the payment intent's refunds and reuse one whose `metadata.refund_id` matches, like the other two adapters. Or refuse to requeue a `refund.create` row older than 24 hours without a lookup.

### 🟡 A refund that fails after it succeeded is dropped as `STALE`, `src/modules/payments/paymentProcessing.service.ts:227`
**Problem**: Stripe documents that a refund can move from `succeeded` to `failed` later (for example a closed card). That event is recorded as `STALE` and nothing else happens. The review screen flags only `FAILED` outcomes (`paymentSearch.service.ts:120`), and no log line marks it.
**Why it matters**: The money came back to the merchant, but the ledger and the credit note say it went to the customer. Nobody is told.
**Suggested fix**: When a refund event says `failed` for a `succeeded` refund, log at error and record the event outcome as `FAILED` with a code such as `refund_reversed_after_success`, so it shows as flagged. Add it to the known limitations if the ledger itself is not corrected.

### 🟡 The Razorpay refund takes the first payment of the link without checking its status, `src/modules/gateways/adapters/razorpay/razorpay.adapter.ts:83`
**Problem**: `payments?.[0]?.payment_id` is used as the payment to refund. If Razorpay lists failed tries on the link as well, the first entry may not be the captured payment, and the refund is refused or, worse, sent against the wrong payment id. I am not sure how Razorpay orders or filters this list, so treat it as a risk to check in the sandbox (limitation 13). The Cashfree path filters `order_status === 'PAID'`.
**Suggested fix**: Pick the entry whose status is `captured`, and fail with `no_payment` when there is none.

### 🟡 Staff can list and requeue every branch's outbox jobs, and requeue is not audited, `src/modules/outbox/outbox.controller.ts:35`
**Problem**: Both outbox routes ask for `payments.reconcile`, which staff hold, with no branch scope, while spec 0008 C-AC-5 says an admin requeues. `OutboxService.requeue` (`outbox.service.ts:82`) changes a row with no audit entry, which breaks the AGENTS.md rule that every change to data goes through `AuditLogService`.
**Why it matters**: A staff user sees refund and attempt ids of other branches and can restart their money jobs, with no record of who did it.
**Suggested fix**: Require `gateways.manage` (admin) for the outbox routes, or scope them, and write an audit row on requeue.

### 🟡 Two queries run at once on one interactive transaction, `src/modules/gateways/routing.service.ts:35`
**Problem**: `Promise.all([tx.gatewayConfig.findMany(...), tx.gatewayHealth.findMany(...)])` sends two queries on the same transaction connection. The API test run prints `Calling client.query() when the client is already executing a query is deprecated and will be removed in pg@9.0` many times, and this is the likely source.
**Why it matters**: It works today because `pg` queues the second query, but a `pg` upgrade turns it into an error on the payment creation path.
**Suggested fix**: Await the two reads one after the other. Search for other `Promise.all` calls on a `tx`.

### 🟡 A checkout past its own expiry that the provider still calls open leaves the customer with no way to pay, `src/modules/payments/payment.service.ts:151`
**Problem**: When the stored `expiresAt` has passed but the provider still answers `pending` (Razorpay expires links with a background job, and clocks differ), `settleStaleAttempt` changes nothing and `stateOf` answers the old attempt. `toPaymentDto` then returns `checkoutUrl: null` because the page has expired. The customer gets a pending payment, no page, and no error until the provider closes the link or the 35 minute reconcile runs.
**Suggested fix**: In this case answer a clear retry later error (for example `IDEMPOTENCY_KEY_IN_FLIGHT` style, or a new code) so the frontend can say "try again in a few minutes", and cover it with a test.

### 🟡 A late success on an old attempt leaves the newer checkout page open, `src/modules/payments/paymentProcessing.service.ts:349`
**Problem**: If attempt 1 was closed (timeout or expiry) and attempt 2 is pending, a late success for attempt 1 marks the payment paid and allocates, but attempt 2 stays `pending` with a live checkout URL.
**Why it matters**: The customer can still pay attempt 2, which becomes excess and needs a manual refund. It is handled correctly as money, but it invites a double charge.
**Suggested fix**: When a success makes the payment paid, also expire the other in flight attempt of that payment (or at least stop returning its URL), and add an e2e case.

## Nits
- ⚪ `src/bootstrap.ts:66`, CORS `methods` has no `PUT`, but `PUT /gateways/:gateway` and `PUT /users/:id/branches` exist. Harmless while only the Next server calls the API, but inconsistent.
- ⚪ `src/config/configuration.ts:122`, production accepts the sample `JWT_ACCESS_SECRET` from `.env.example` (it is long enough). Refuse that exact value.
- ⚪ `src/seed.ts:19`, `console.log` against the AGENTS.md logging rule. Fine for a CLI, but say so in a comment or use the logger.
- ⚪ `src/modules/gateways/adapters/stripe/stripe.adapter.ts:119`, `fetchStatus` maps a `complete` session with `payment_status: 'unpaid'` (async payment failed) to `pending`, so reconcile can never close it if the webhook is lost.
- ⚪ `src/common/utils/redact.ts:1`, `pass(word)?` and `e-?mail` match any key that contains them (`bypass`, `emailVerifiedAt`). Safe direction, but it can hide useful audit fields.

## Strengths
- The money core is solid: decide, call the provider, then save, with no network call in a transaction; the fixed lock order on every money path; amounts always taken from the locked invoice; idempotency per user with a request hash; one event id applied once; and `assertCountersConsistent` in the money tests.
- Webhook verification is right for all three providers: exact raw bytes, constant time compares, fail closed with no secret, a timestamp window for Cashfree, and dedupe on the signed body where the event id header is not signed.
- The refund design reserves money at creation, so parallel refunds cannot exceed the cap, and the Cashfree and Razorpay retries now look up before they create and treat "could not look" as retry, not as "no refund".
- Auth is careful: role and permissions read fresh from the database each request, fail closed `PermissionGuard`, out of scope rows answer 404, refresh token rotation in one conditional update with reuse detection, and an account lock that is one SQL statement.

## Test coverage
Ran in this review: `pnpm typecheck` (clean), `pnpm test` (45 files, 432 tests pass) and `pnpm test:e2e` against the local services (29 files, 513 tests pass). The earlier review's gaps are closed: refund events with no amount, another amount or another currency; Cashfree lookups that fail with a 5xx; Razorpay pagination and the second lookup; and expiry with 0 paid for Cashfree and for reconcile. Not covered: webhooks under the `write` limit (Major 1), a `down` gateway returning to routing (Major 2, and the test name claims more than it checks), a refund that fails after success, a Stripe refund retried after the idempotency window, staff access to the outbox routes, and a late success while a newer attempt is open.
