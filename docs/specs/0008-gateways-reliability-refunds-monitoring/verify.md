# Verify: gateways, reliability, refunds and monitoring · spec 0008 · updated 2026-12-06
_Steps derived from the spec 0008 acceptance criteria, one section per part. `/check verify` runs these; `/test` locks the durable ones._

## Part A · Cashfree gateway (row 16)

### Commands
- [ ] With `CASHFREE_CLIENT_ID` and `CASHFREE_CLIENT_SECRET` (sandbox) set, create a payment attempt on Cashfree and open the link → a `payments-test.cashfree.com` page for the right rupee amount → A-AC-1, A-AC-2
- [ ] Post a signed `PAYMENT_LINK_EVENT` with status `PAID` to `/api/v1/webhooks/cashfree` → 200, payment paid, invoice paid → A-AC-3
- [ ] Same body twice → one `payment_events` row; wrong secret, old timestamp or no signature → 400 `WEBHOOK_SIGNATURE_INVALID` and nothing stored → A-AC-3
- [ ] A paid event with a lower `link_amount_paid` → 200, event `failed` with `amount_mismatch`, no payment change → A-AC-3
- [ ] `pnpm test`, `pnpm test:e2e`, `pnpm openapi:generate` (no diff) in the backend and `pnpm typecheck`, `pnpm test`, `pnpm build` in the frontend → green → A-AC-1 to A-AC-4

### Acceptance-criteria coverage
- A-AC-1 and A-AC-2 adapter unit tests and the sandbox step · A-AC-3 webhook steps and the API tests · A-AC-4 allow list test

## Part B · gateway configuration and weighted routing (row 17)

### Commands
- [ ] As admin, `GET /api/v1/gateways` → three gateways with `enabled`, `weight`, `available` and `health`; as staff and customer → 403 → B-AC-1
- [ ] `PUT /api/v1/gateways/RAZORPAY` `{ "enabled": true, "weight": 40 }` → 200 and one `gateway_config` audit row; `{ "enabled": true, "weight": 0 }`, `{ "enabled": false, "weight": 10 }`, a gateway with no keys, switching the last gateway off, weight 101 → 422 or 400 each → B-AC-1
- [ ] With Stripe off and Razorpay on, pay an INR invoice → a `rzp.io` page; a USD invoice → still Stripe → B-AC-2
- [ ] `select routing_snapshot from payment_attempts` → `reason`, `weights` and `roll` on each attempt → B-AC-2
- [ ] Make a gateway fail three times (wrong keys) → `gateway_health` shows `degraded`, five times → `down`, and new INR payments skip it; one success sets it back to `healthy` → B-AC-3
- [ ] `pnpm test` (the 10,000 roll spread test), `pnpm test:e2e`, `pnpm openapi:generate` (no diff) → green → B-AC-1 to B-AC-4

### Acceptance-criteria coverage
- B-AC-1 config steps · B-AC-2 routing steps · B-AC-3 health step · B-AC-4 the spread test and the disabled gateway step

## Part C · background processing and outbox (row 18)

### Commands
- [ ] `insert into outbox_events (type, aggregate_type, aggregate_id, payload) values ('payment.reconcile','payment_attempt','<id>','{}')` with the worker on → within `OUTBOX_POLL_SECONDS` the row is `sent` → C-AC-2
- [ ] Make a handler fail (a reconcile for an attempt with wrong provider keys) → `attempts` 1, `last_error` a short code, `available_at` 30 seconds later, then 60, 120 → C-AC-2
- [ ] After `OUTBOX_MAX_ATTEMPTS` failures the row is `dead`; `GET /api/v1/outbox?status=DEAD` lists it without a payload; `POST /api/v1/outbox/<id>/requeue` as admin or staff puts it back → C-AC-5
- [ ] Stop the app while a job runs, start it again → the job runs again after its 60 second lease → C-AC-2
- [ ] A customer token on `/api/v1/outbox` → 403 → C-AC-5
- [ ] `pnpm test`, `pnpm test:e2e`, `pnpm openapi:generate` (no diff) → green → C-AC-1 to C-AC-5

### Acceptance-criteria coverage
- C-AC-1 rollback test · C-AC-2 run, retry, dead and lease steps · C-AC-3 the reconcile and refund handlers (parts E and F) · C-AC-4 unchanged webhook route · C-AC-5 list and requeue steps
