# 0004. Razorpay gateway (scope row 15)

## Summary

Razorpay becomes a second way to pay, next to Stripe, behind the same `GatewayAdapter` seam. A customer pays on a Razorpay hosted Payment Link, and a signed Razorpay webhook marks the payment paid through the same processing code as Stripe. Until row 17 adds weighted routing, one small function picks Razorpay for an INR invoice when an admin has enabled it, and Stripe otherwise. No Razorpay script runs in the browser.

## Requirements

**User stories**:
- As a customer with an INR invoice, I want to pay with UPI or a card on Razorpay's page.
- As a developer, I want Razorpay to plug into the same code as Stripe, so a gateway bug is fixed once.
- As an admin, I want Razorpay off until I switch it on, so nothing changes by surprise.

**Acceptance criteria**:
- **AC-1**: A `RazorpayAdapter` in `src/modules/gateways/adapters/razorpay/` implements `GatewayAdapter`. It is the only place the `razorpay` package is imported (the Biome restriction already covers it). It exists only when `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET` are set.
- **AC-2**: `createCheckout` creates a Payment Link: `amount` equal to the attempt amount in paise, `currency` `INR`, `accept_partial` false, `reference_id` equal to our attempt id, a `description` of `Invoice <number>`, `expire_by` taken from the existing `input.expiresAtSeconds` (the attempt's creation time plus the 31 minutes of `CHECKOUT_LIFETIME_MS`; Razorpay needs at least 15 minutes ahead), `callback_url` `APP_BASE_URL/payments/<paymentId>` with `callback_method` `get`, and `notes` carrying `payment_id`, `attempt_id` and `invoice_id`. The link id is saved as `provider_reference` and `{ url, expiresAt }` (ISO 8601, the same shape as Stripe) in `checkout_data`. Razorpay refuses any currency but INR, so a non INR invoice is never routed here (AC-5).
- **AC-3**: The return to `callback_url` proves nothing. The status page shows only what the backend recorded from a verified webhook (spec 0006 child 0003 AC-10), and the address query Razorpay adds is ignored.
- **AC-4**: Payment Links have no idempotency header. Before creating, `createCheckout` looks up links by `reference_id` (our attempt id). If one exists it returns it instead of creating a second, so the crash recovery path of spec 0006 child 0002 AC-4 cannot make two links for one attempt. The lookup and the create both run under the same `GATEWAY_TIMEOUT_MS` limit, as one call. A recovery that happens more than 16 minutes after the attempt was created leaves `expire_by` under Razorpay's 15 minute minimum, so the create is refused and the attempt fails as `provider_error`. That is accepted and the customer simply tries again.
- **AC-5**: `chooseGateway(invoice, configs, registry)` is one pure function used by payment creation and by a retry attempt. It returns Razorpay when the invoice currency is INR, the `gateway_configs` row for Razorpay is enabled, and the registry has a Razorpay adapter. Otherwise it returns Stripe, and Stripe's own `enabled` flag is ignored until row 17. When the pick is Stripe and the registry has no Stripe adapter, payment creation answers `503 SERVICE_UNAVAILABLE`, and that check moves from `payment.service.ts` into this function. The configs are read inside the first transaction, uncached (spec 0001 rule 14). The routing snapshot stores `{ gateway, reason }` with the reason `inr_razorpay_enabled` or `default_stripe`. Row 17 replaces the body of this one function.
- **AC-6**: `POST /api/v1/webhooks/razorpay` is `@Public()` and `@SkipThrottle()`, reads the raw bytes, and checks `X-Razorpay-Signature` as the hex HMAC SHA256 of the raw body with `RAZORPAY_WEBHOOK_SECRET`, compared in constant time after checking both buffers have the same length. With no webhook secret set the adapter fails closed, like Stripe's: every request is invalid. A missing or wrong signature answers `400 WEBHOOK_SIGNATURE_INVALID`. The dedupe key is the SHA 256 of the raw body, not the `X-Razorpay-Event-Id` header, because the signature does not cover the header and anyone holding a captured signed body could replay it with fresh ids. Events map to the shared kinds: `payment_link.paid` is `payment_succeeded` with `amountMinor` taken from `amount_paid`, so a link that was not paid in full is stored as `failed` with `amount_mismatch` by the shared check instead of being hidden; `payment_link.expired` is `payment_expired`; `payment_link.cancelled` is `payment_failed`; `payment_link.partially_paid` and every other event are `ignored` (stored with outcome `duplicate_state`).
- **AC-7**: The shared processing (spec 0006 child 0003) is reused unchanged for Razorpay: matching by `notes.attempt_id` first and the link id as `provider_reference` second, the amount and currency check against the attempt (`amount_mismatch`), duplicates, late and out of order events, allocation caps and audit rows. The only change to it is that the gateway comes from the route, not a constant.
- **AC-8**: `GatewayAdapter.verifyWebhook` takes `(rawBody, headers)`. The Stripe adapter reads `stripe-signature` from the headers and behaves as before. `payment.service.ts` and `webhook.service.ts` no longer name Stripe: they take the gateway from `chooseGateway` and from the route. Only the Stripe adapter, `chooseGateway` and the registry that builds the adapters name a provider.
- **AC-9**: Frontend: no new page or script. `checkoutUrl` allow list becomes `https://checkout.stripe.com/` and `https://rzp.io/` (Razorpay's short link host). Any other address is refused as today. The Pay button, its server action, the status page and the polling are unchanged. Tests use mocked Razorpay responses and a webhook signed with the real algorithm and a test secret. No test calls Razorpay.

## Decision

**Chosen option**: Option 1, Razorpay Payment Links on Razorpay's hosted page, with the webhook as the only source of truth.

**Implementation skills**: `prisma-client-api` (`prisma/skills`, `.claude/skills/prisma-client-api/`) · `nestjs-production` (`nestjs/agent-skills`, `.claude/skills/nestjs-production/`). No Razorpay agent skill is installed: the build checks Razorpay's current Payment Links and webhook documentation for the exact field names (see Follow-up).

Rejected: Orders plus the Standard Checkout modal (a Razorpay script in the page, a signed callback to verify, and more frontend and accessibility surface for the same result); always Stripe until row 17 (the adapter would be untestable in a real flow); a deployment wide environment switch for the gateway (a second config source that row 17 must remove).

## Feature design

**Data model sketch**: no change. `gateway` already has `razorpay`, `gateway_configs` already has a Razorpay row (off, weight 0, from the seed), and `payment_attempts.provider_reference` is unique per gateway.

**State transitions**: none new. Attempts and payments follow spec 0006 child 0003.

**API surface**:

| Endpoint | Method | Key inputs | Key outputs | Auth | Key errors |
| --- | --- | --- | --- | --- | --- |
| `/api/v1/webhooks/razorpay` | POST | raw body, `X-Razorpay-Signature` | 200 empty envelope | none, the signature is the guard | 400 `WEBHOOK_SIGNATURE_INVALID`, 500 (retry) |
| `POST /api/v1/payments` | POST | unchanged | unchanged, `checkoutUrl` may be a Razorpay link | unchanged | adds nothing |

**Value sourcing**:

| Action | Value produced or displayed | Source |
| --- | --- | --- |
| Pick gateway | which gateway | `chooseGateway`: invoice currency, the `gateway_configs.enabled` row, `registry.has` |
| Create link | amount, currency | the attempt row (`amount_minor`, `currency`), which equals the payment |
| Create link | `reference_id` | our attempt id (36 characters, within Razorpay's 40) |
| Create link | `expire_by` | `input.expiresAtSeconds`, the existing value (attempt `created_at` plus 31 minutes, in Unix seconds) |
| Create link | callback and notes | `APP_BASE_URL`, payment id, attempt id, invoice id |
| Save | `provider_reference`, `checkout_data` | Razorpay's link id, and `{ url: short_url, expiresAt: ISO from expire_by }` |
| Webhook | expected amount | `amount_paid` of the link, compared to the attempt amount by the shared check |
| Webhook | dedupe key | SHA 256 of the raw body (the event id header is not signed) |
| Webhook | attempt | `notes.attempt_id`, then `payment_link.id` equal to `provider_reference` |
| Webhook | expected amount and currency | the attempt row, compared in paise and upper case |
| Webhook | signature | HMAC SHA256 of the raw body with `RAZORPAY_WEBHOOK_SECRET` |
| Frontend | redirect target | the backend `checkoutUrl`, allowed only on the two hosts above |

**Key invariants**: the amount is never taken from the browser; a payment is marked paid only by a verified webhook whose amount equals the attempt; one attempt has at most one Razorpay link; Razorpay keys and the webhook secret never leave the server.

**Security model**: the webhook signature is the only guard on a public route; the raw bytes are verified before anything is stored; the comparison is constant time; keys are environment only. Payment data scope: Razorpay hosts the page, so no card or UPI detail reaches this system.

**Configuration required**: `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` (umbrella). Local testing uses a Razorpay test mode account and a tunnel to the webhook (manual, not CI).

**Critical test scenarios**:
- Adapter with mocked SDK: the link request has the right amount, currency, reference, expiry, callback and notes; a failure becomes a safe `provider_error`, verifies **AC-2**
- Lookup first: an existing link for the attempt is returned and no second create happens, verifies **AC-4**
- Pick: INR and enabled gives Razorpay, USD gives Stripe, disabled gives Stripe, no Stripe adapter and no Razorpay gives 503, verifies **AC-5**
- Webhook signing: a correct signature passes, a wrong, missing or tampered one is 400 and stores nothing, no webhook secret set fails closed, a replay with a new event id header stores no second row, verifies **AC-6**
- Happy path: signed `payment_link.paid` marks the payment paid, allocates, pays the invoice, counters consistent, verifies **AC-7**
- Replay and order: the same event twice, an expiry after a paid, a paid after an expiry, a wrong amount, verifies **AC-7**
- Mapping: partially paid and other events are stored and ignored, a paid event with a lower `amount_paid` is recorded as `amount_mismatch`, verifies **AC-6**
- Stripe regression: every spec 0006 webhook test still passes with the new header interface, verifies **AC-8**
- Frontend: the allow list accepts the two hosts and refuses others, verifies **AC-9**

## Build plan

1. Backend: change `verifyWebhook` to `(rawBody, headers)` and the webhook route to take the gateway, make payment creation and retry gateway neutral, add `chooseGateway`, and keep every Stripe test green, satisfies **AC-5**, **AC-7**, **AC-8**
2. Backend: `pnpm add razorpay`, the Razorpay settings, `RazorpayAdapter.createCheckout` with the lookup first rule, satisfies **AC-1** to **AC-4**
3. Backend: `RazorpayAdapter.verifyWebhook`, the event mapper and `POST /webhooks/razorpay`, satisfies **AC-6**
4. Backend: API tests for every scenario above using a fake Razorpay adapter and the real signing algorithm, regenerate `openapi.json`, satisfies **AC-1** to **AC-8**
5. Frontend: extend the checkout allow list and its tests, satisfies **AC-9**

## Consequences

**Positive**: a second gateway with almost no new processing code; Razorpay stays off until enabled; the frontend and the status page do not change.

**Negative / tradeoffs**: the lookup before create adds one provider call on the crash recovery path; a customer who pays part of a link (not possible with `accept_partial` false) would be an ignored event, so the field names must be checked against Razorpay's current documentation during the build; until row 17 an admin cannot enable Razorpay through the API (only the database), which row 17 fixes.

**Neutral**: no schema change and no new route for customers.

## Follow-up

- [ ] Check Razorpay's current Payment Links and webhook documentation for the exact request and event field names before the build, and adjust the adapter mapping if they differ from this spec.
- [ ] Enable and weight Razorpay from an admin screen and API (row 17).
- [ ] Refunds through Razorpay (row 21).
- [ ] Partial payment handling for Payment Links if `accept_partial` is ever turned on.
