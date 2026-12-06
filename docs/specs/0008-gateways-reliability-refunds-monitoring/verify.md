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
- [ ] Stop the app while a job runs, start it again → the job runs again after its lease (5 minutes at least) → C-AC-2
- [ ] A customer token on `/api/v1/outbox` → 403 → C-AC-5
- [ ] `pnpm test`, `pnpm test:e2e`, `pnpm openapi:generate` (no diff) → green → C-AC-1 to C-AC-5

### Acceptance-criteria coverage
- C-AC-1 rollback test · C-AC-2 run, retry, dead and lease steps · C-AC-3 the reconcile and refund handlers (parts E and F) · C-AC-4 unchanged webhook route · C-AC-5 list and requeue steps

## Part E · reconciliation (row 20)

### Commands
- [ ] Leave a Stripe test payment unpaid, then `POST /api/v1/payments/<id>/reconcile` as staff → `pending`; pay it on Stripe's page but stop the webhook forwarding, reconcile again → `paid`, invoice paid, one `payment_events` row with type `reconcile.paid` → E-AC-1, E-AC-2
- [ ] Reconcile the same payment again → `nothing_to_do` and no change; then let the late webhook arrive → a normal repeat, no second allocation → E-AC-2
- [ ] Let a session expire and reconcile → attempt `failed` with `expired`, payment `failed` → E-AC-2
- [ ] Stop the provider's network and reconcile → 503, `gateway_health` shows one more failure, nothing changed → E-AC-2
- [ ] Customer token → 403; staff of another branch → 404 → E-AC-3
- [ ] With the worker on and `RECONCILE_STALE_MINUTES=1`, leave an attempt pending → a `payment.reconcile` job appears once, runs, and the audit rows carry actor `reconcile` → E-AC-3, E-AC-4
- [ ] `pnpm test`, `pnpm test:e2e`, `pnpm openapi:generate` (no diff) → green → E-AC-1 to E-AC-4

### Acceptance-criteria coverage
- E-AC-1 adapter unit tests · E-AC-2 reconcile and repeat steps · E-AC-3 route, scope and scheduled steps · E-AC-4 the audit actor checks

## Part D · retry and multiple attempts (row 19)

### UI / manual
- [ ] Open a failed payment's status page as the customer → "Try again" is a button, and pressing it opens a new payment page (a new attempt on the same payment) → D-AC-1, D-AC-4
- [ ] Press Try again twice quickly → one new attempt only → D-AC-4

### Commands
- [ ] Let a Stripe session pass its expiry, press Pay on the invoice → the old attempt is `failed` (`expired`) and a new `pending` attempt exists on the same payment → D-AC-2
- [ ] Pay the old session on Stripe, stop the webhook, wait for the expiry, press Pay → 409 `INVOICE_NOT_PAYABLE` and the payment is `paid` → D-AC-2
- [ ] Stop the provider's network, press Pay after the expiry → 503 and nothing changed → D-AC-2
- [ ] Two attempts both paid → payment `paid`, one allocation, `excess_minor` equal to the second amount, shown in `GET /api/v1/payments` as `excess` → D-AC-3
- [ ] `pnpm test`, `pnpm test:e2e`, `pnpm openapi:generate` (no diff) in the backend and `pnpm test`, `pnpm build` in the frontend → green → D-AC-1 to D-AC-4

### Acceptance-criteria coverage
- D-AC-1 retry step · D-AC-2 expiry, paid and unreachable steps · D-AC-3 double success step · D-AC-4 button steps

## Part F · refunds (row 21)

### Commands
- [ ] Pay an invoice, then `POST /api/v1/refunds` as staff with `{ paymentId, attemptId, amount: 20000, reason: "CUSTOMER_REQUEST" }` and an `Idempotency-Key` → 201 `PENDING`; the allocation `reversed_minor`, payment and attempt `refunded_minor` moved; a `refund.create` job is queued → F-AC-1, F-AC-2
- [ ] With the worker on, the job asks the provider and the refund gets a `provider_refund_id` → F-AC-3
- [ ] After the provider's refund event (Stripe `refund.updated` succeeded) → refund `SUCCEEDED`, invoice allocated down and credited up by the amount, one credit note, the invoice still `paid` → F-AC-4
- [ ] The same event twice, and a later `failed` event → no second credit note → F-AC-4
- [ ] A provider refusal → refund `FAILED` with a code, every counter back where it was → F-AC-3
- [ ] More than refundable, a second refund past the remaining amount, two parallel refunds for the same money → 422 `REFUND_EXCEEDS_REFUNDABLE` for the loser → F-AC-1
- [ ] Refund the whole invoice → status `credited` → F-AC-4
- [ ] `EXCESS_COLLECTION` with no excess → 422; with excess → 201, no credit note → F-AC-2
- [ ] A customer token → 403; staff of another branch → 404; the same key and body → the same refund; the same key with another amount → 422 → F-AC-1
- [ ] `GET /api/v1/refunds?paymentId=<id>&status=PENDING` → the refund; the counter check (`pnpm test:e2e` runs `assertCountersConsistent`) → F-AC-5
- [ ] `pnpm test`, `pnpm test:e2e`, `pnpm openapi:generate` (no diff) → green → F-AC-1 to F-AC-5

### Acceptance-criteria coverage
- F-AC-1 cap and access steps · F-AC-2 reservation and excess steps · F-AC-3 provider and refusal steps · F-AC-4 event steps · F-AC-5 list step

## Part G · admin payment monitoring (row 22)

### UI / manual
- [ ] Sign in as `admin@example.test` and open `/admin` → payment counts by status, three gateway cards with health, recent failed attempts with the failure in words, and a note when jobs are dead → G-AC-2
- [ ] Open `/admin/payments`, filter by Branch code and Gateway → the list narrows, every branch is visible → G-AC-1
- [ ] Open a payment → the same review as staff plus a Reconcile button (while pending) and a Refund form (when an attempt succeeded) → G-AC-1
- [ ] Refund 10.50 rupees → "The refund was started"; the same page then shows it pending; a second press with the same page is one refund → G-AC-1
- [ ] Open `/admin/gateways`, switch Razorpay on with weight 40 → Saved; try to switch the last gateway off → the server's message; a gateway with no keys has a disabled switch and a notice → G-AC-3
- [ ] Open `/admin`, `/admin/payments` and `/admin/gateways` as a customer and as staff → redirected to their own page → G-AC-4

### Commands
- [ ] `GET /api/v1/admin/overview` as admin → numbers and rows; staff and customer → 403 → G-AC-2
- [ ] `GET /api/v1/payments?gateway=RAZORPAY&branch=MAIN` as admin → filtered; `gateway=NOPE` → 400 → G-AC-1
- [ ] `pnpm test`, `pnpm test:e2e`, `pnpm openapi:generate` (no diff) in the backend and `pnpm typecheck`, `pnpm test`, `pnpm build` in the frontend → green → G-AC-1 to G-AC-4

### Acceptance-criteria coverage
- G-AC-1 list, review, reconcile and refund steps · G-AC-2 dashboard steps · G-AC-3 gateways step · G-AC-4 role step
