# Review, chore/quality-review-and-handover, 2026-12-06

**Reviewed by**: claude-opus-5-5 (author model not stated in the commit)
**Scope**: 17 files, last commit only (`be624c9..26395ab`, branch vs master)
**Verdict**: Changes requested

## Summary
The commit closes eight findings from an earlier money path review: refund retry idempotency for Cashfree and Razorpay, stricter refund event amount and currency checks, failure and expiry events that no longer trip the amount check, a longer outbox lease, health counting limited to payment creation, a locked account guard on change password, and the payment id in the refund attempt lock. It also adds the handover note. Most fixes have the right shape, and typecheck, Biome and the adapter unit tests pass. The main problem is that the Cashfree refund fix treats a transient provider error on the lookup as "no refund exists". That leaves a path open to the exact double refund the fix is meant to close. The new refund event guards also have no tests.

## Major

### 🟠 Cashfree refund lookup treats a 5xx as "refund does not exist", so a retried refund can still be marked failed and refunded twice, `src/modules/gateways/adapters/cashfree/cashfree.adapter.ts:140`
**Problem**: `refundAnswer` returns `null` for any non-ok answer, so a 500, 502 or 503 from `GET /orders/{id}/refunds/{refund_id}` looks the same as a real 404. Take a retry after a POST that timed out but did go through at Cashfree. The second POST is refused for the repeated id (4xx). If the follow-up lookup on line 117 then gets a 5xx, the method returns `failed / refund_refused`. `RefundService.sendToProvider` turns that into a `refund_failed` sync event, `settleRefund` gives the counters back, and staff can refund the same money again. The same applies a few lines up, on line 95: `!orders.ok` returns `failed / no_payment` on a 5xx from the orders lookup, and on a retry the earlier POST may already have succeeded. The comment on lines 98 and 99 promises that "a refund that went through is never reported as failed". The code does not keep that promise.
**Why it matters**: Real money goes out twice, and the ledger shows the first refund as failed. Provider 5xx errors around a timeout are the normal shape of the incident that causes the retry in the first place.
**Suggested fix**: In `refundAnswer`, return `null` only on a 404. Throw `GatewayFailure('provider_error')` on 5xx and on any other unexpected status, so the outbox retries later. Do the same for the orders lookup: throw on a 5xx, and keep `failed / no_payment` only for an ok answer with no paid order. Add unit cases for "POST refused, then lookup 503 → throws" and "orders 500 → throws".

### 🟠 The new refund event guards (missing amount, wrong currency) have no tests, `src/modules/payments/paymentProcessing.service.ts:217`
**Problem**: Finding 10 changed how refund events branch. A refund event with `amountMinor === null` is now `amount_mismatch`, where before it was applied. A non-null currency that differs from the refund's currency is also now `amount_mismatch`. No unit or e2e test sends a refund event without an amount or with the wrong currency. `test/refunds.e2e-spec.ts` only sends matching amounts.
**Why it matters**: This branch decides whether a provider event settles or releases refunded money. A regression in either direction would go unnoticed: a refund settled on an unchecked event, or a valid event wrongly left pending forever (there is no refund status check, limitation 14). Under the review guide, untested branching logic on a money path is Major.
**Suggested fix**: In `test/refunds.e2e-spec.ts`, add a case for a signed refund event with no amount, one with a different amount and one with a USD currency. Assert `outcome: FAILED`, `processingError: 'amount_mismatch'`, the refund still `PENDING`, and `assertCountersConsistent`.

## Minor

### 🟡 Razorpay refund lookup reads only the first page, and a refusal is not looked up again, `src/modules/gateways/adapters/razorpay/razorpay.adapter.ts:170`
**Problem**: `fetchMultipleRefund(paymentId)` is called without `{ count }`, so Razorpay returns its default page of 10. A payment with more than 10 partial refunds would miss ours and create a second one. Also, unlike the Cashfree path, a 4xx on `payments.refund` (line 112) is reported as `failed` with no second lookup. If the list is briefly stale after a timed out create, Razorpay may refuse the retry with "amount exceeds refundable" while the first refund exists, and the money is released. Check then create is also not atomic: two concurrent runs, or a still in flight SDK call that `callProvider` stopped waiting for, can both create. Today only the outbox lease and the 30 second backoff prevent that.
**Why it matters**: These are rare cases, but each one ends in a double refund.
**Suggested fix**: Pass `{ count: 100 }` (and page if `count` equals the limit). On a 4xx, call `existingRefund` again before returning `failed`, the same way the Cashfree path does. Note the remaining race in the handover limitations.

### 🟡 Health counting is now one sided, and the spec and handover note disagree with the code, `src/modules/payments/reconcile.service.ts:81`
**Problem**: Reconcile no longer records failures, but it still calls `recordSuccess` (line 87), which sets `consecutive_failures = 0` and `healthy`. A provider whose create endpoint fails while status lookups work would have its create failure count reset by every scheduled reconcile, so it may never reach `degraded` or `down`. Spec 0008 B-AC-3 ("health is recorded after every provider call") and E-AC-2 ("a provider failure records one") were not updated. The handover note's finding 5 says `down` "has no automatic recovery", but B-AC-3 and this code both reset it on a reconcile success.
**Why it matters**: Health routing can hide an outage on the money creating path, and the documents describe a different design from the one that ships.
**Suggested fix**: Pick one rule. Either a reconcile success resets only a `down` status (recovery) and leaves the create failure count alone, or reconcile stays out of health entirely. Then update spec 0008 B-AC-3 and E-AC-2 and correct the sentence in `docs/guides/quality-review-and-handover.md`.

### 🟡 The outbox lease is a fixed 5 minutes, not tied to the settings it must outlast, `src/modules/outbox/outbox.worker.ts:14`
**Problem**: The lease has to be longer than one full batch, which is `OUTBOX_BATCH` × `GATEWAY_TIMEOUT_MS` plus database time. Both are settings: the defaults give 100 seconds, but 10 × 60 seconds is already 600 seconds. Spec 0008 C-AC-2 still says 60 seconds. The final `update` in `runOne` also does not check that this worker still holds the lease.
**Why it matters**: If someone raises either setting, a row can be claimed twice, and refund idempotency on Razorpay depends on that not happening.
**Suggested fix**: Derive the lease from the settings, for example `outboxBatch * gatewayTimeoutMs * 2` with a floor, or make it a setting of its own. Update C-AC-2.

### 🟡 A locked account's change password call says the current password is wrong when it may be right, `src/modules/auth/account.service.ts:172`
**Problem**: While the account is locked, the right password gets `CURRENT_PASSWORD_WRONG` / "The current password is not right." A signed in user is told something false and may go through a reset they do not need. Because the lock counter is shared, an attacker at the login form can keep a real user locked out of change password. The OpenAPI description on `account.controller.ts:113` does not mention the lock.
**Why it matters**: It confuses users and generates support load. The caller already has a session, so a distinct message reveals nothing about the password: the guard runs before `verify`, which already removes the guessing oracle.
**Suggested fix**: Answer with a lock specific code (for example a new `ACCOUNT_LOCKED`; a new code stays in v1) or a message such as "Too many attempts, try again later". Document it on the route and regenerate `openapi.json`.

### 🟡 Regression tests cover only part of the expiry fix and the refund retry paths
**Problem**: The "amount paid 0 on expiry" test exists for the Razorpay webhook only. There is none for a Cashfree `EXPIRED` event with `link_amount_paid: '0.00'` (the existing test sends `'800.00'`), and none for the reconcile path, where `fetchStatus` returns `expired` with `amountMinor: 0n`. The Razorpay refund spec does not cover the 4xx refusal path, and the Cashfree spec does not cover a non-404 lookup failure.
**Suggested fix**: Add these focused cases next to the existing ones.

## Nits
- ⚪ `src/modules/payments/paymentProcessing.service.ts:220`: refund events allow a `null` currency, but payment success events require one. Either make them match or add a comment saying why.
- ⚪ `src/modules/payments/paymentProcessing.service.ts:276`: the comment says "What Stripe says", but the check covers all three providers.
- ⚪ `src/modules/gateways/adapters/razorpay/razorpay.adapter.ts:171`: `as unknown as RazorpayRefundEntity[]` is a double cast. The SDK's `Refunds.RazorpayRefund` type may already carry `notes` and `receipt`.
- ⚪ `src/modules/outbox/outbox.worker.ts:13`: the comment runs to about 170 columns. Wrap it like the other comments.
- ⚪ `src/modules/gateways/adapters/razorpay/razorpay.adapter.spec.ts:216`: `beforeEach` sets `sdk.fetch.mockResolvedValue` without a reset. That is harmless as the last block, but it would leak into any later block.

## Strengths
- The Cashfree flow (look up, then POST, then look up again after a refusal) is the right design for a provider that refuses a repeated id. The unit tests check that a known refund sends no POST.
- Limiting `mismatch` to success events is correct and well explained. The new Razorpay e2e test checks the whole effect: event `APPLIED`, attempt and payment `FAILED`, so a retry is possible.
- The lock guard runs before `passwords.verify`, so a locked account gives no oracle. The e2e test confirms the refused call does not extend the lock.
- Adding `payment_id` to the attempt `FOR NO KEY UPDATE` stops a refund from locking another payment's attempt out of order.

## Test coverage
Typecheck, `biome check src test` and the gateway adapter unit tests (38) pass in this review. The e2e suites were not run here, since they need the services. Covered: the Cashfree retry happy paths, Razorpay reuse of an existing refund, the Razorpay expiry with amount paid 0, the reconcile health expectation, and change password while locked. Not covered: refund events with no amount or the wrong currency (Major above), Cashfree lookups that fail with a 5xx, the Razorpay refusal and pagination paths, and expiry with amount paid 0 for Cashfree and for reconcile.
