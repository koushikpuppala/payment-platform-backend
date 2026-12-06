# Verify: invoices, payments and access · spec 0006 · updated 2026-12-06
_Steps derived from the spec 0006 acceptance criteria, one section per child (one row each). `/check verify` runs these; `/test` locks the durable ones._

## Child 0001 · customer invoices (row 7)

### UI / manual
- [x] Seed with `SEED_DEMO_DATA=true`, sign in as `asha@example.test`, open `/invoices` → INV-2026-0001 and INV-2026-0003 show, newest issued first → AC-1, AC-7
- [x] Click the Due header, then filter Status to Paid → the address bar changes and only INV-2026-0003 shows → AC-1, AC-7
- [x] Open INV-2026-0001 → two items, total and outstanding both ₹17,000.00; open the paid invoice → outstanding ₹0.00 → AC-2, AC-3
- [x] While signed in as Asha, open Ben's invoice id and a random uuid → both show the same not found page, no data → AC-2, AC-8
- [x] Sign in as a customer with no invoices (a freshly registered one) → empty state "No invoices yet" → AC-7
- [x] Stop the backend, load `/invoices` → the retry state shows, and Try again reloads → AC-7 (seen: the session retry state from row 6 shows first, since the session check runs before the list; the list's own retry state is covered by unit tests only)
- [x] Vary the money: open the USD invoice (INV-2026-0002 for Ben) → amounts show in dollars, not rupees → AC-2 (value sourcing: currency)

### Commands
- [x] `GET /api/v1/invoices` with a staff and with an admin token → 403; with no token → 401 → AC-4
- [x] `GET /api/v1/invoices?sort=total` and `?status=nonsense` and `?limit=101` → 400 each → AC-1
- [x] `pnpm db:seed` twice with demo data on → the second run changes no row counts, and `assertCountersConsistent` passes → AC-5
- [x] `NODE_ENV=production SEED_DEMO_DATA=true pnpm db:seed` → refuses with a clear message → AC-5
- [x] `SEED_ADMIN_EMAIL` set with a password under 12 characters → the seed stops with a clear message; with a valid one it creates one admin once → AC-9
- [x] `pnpm openapi:generate` → no diff against the committed `openapi.json` → AC-6
- [x] `pnpm test`, `pnpm test:e2e` (backend) and `pnpm test`, `pnpm build` (frontend) → all green → AC-1 to AC-9

### Acceptance-criteria coverage
- AC-1 covered by the list, sort and filter steps and the 400 step · AC-2 detail, not found and USD steps · AC-3 paid and open outstanding steps · AC-4 role step · AC-5 seed twice and production steps · AC-6 openapi step · AC-7 list, empty, retry steps · AC-8 not found step · AC-9 admin seed step

## Child 0002 · pay an invoice through Stripe (row 8)

### UI / manual
- [ ] Sign in as `asha@example.test` (demo seed), open the open invoice INV-2026-0001 → a "Pay now" button shows; open the paid invoice → no button → AC-8
- [ ] With `STRIPE_SECRET_KEY` set to a Stripe test key, press "Pay now" → the browser goes to a `checkout.stripe.com` page showing `Invoice INV-2026-0001` and the outstanding amount in rupees → AC-1, AC-5, AC-8
- [ ] Go back and press "Pay now" again on the same page → the same Stripe page opens and the database still has one payment and one attempt → AC-3
- [ ] Reload the invoice page and press "Pay now" (a new key) → the same live payment and page come back → AC-4
- [ ] Switch JavaScript off and press "Pay now" → the form still posts and redirects → AC-8
- [ ] Vary the currency: pay the USD invoice (Ben) → Stripe shows dollars → AC-5 (value sourcing: currency)
- [ ] Remove the Stripe key and restart, press "Pay now" → an inline "not available" message and no payment row → AC-7

### Commands
- [ ] `POST /api/v1/payments` with a customer bearer, `{ "invoiceId": "<open invoice>" }` and `Idempotency-Key: verify-0001` → 201 with `paymentId`, `status PENDING`, `amount`, `checkoutUrl` → AC-1
- [ ] Repeat it with the same key → 201 with the same body; with the same key and another invoice → 422 `IDEMPOTENCY_KEY_REUSED`; with no key → 400; with key `short` → 400 → AC-3
- [ ] Send `{ "invoiceId": "...", "amount": 1 }` → 400 (no amount is ever accepted) → AC-2
- [ ] Use Ben's token on Asha's invoice id → 404; a staff token → 403; a paid invoice → 409 `INVOICE_NOT_PAYABLE` → AC-2, AC-6
- [ ] Set `GATEWAY_TIMEOUT_MS=1` and call it → 504 `GATEWAY_TIMEOUT`, the attempt is `failed` with `timeout`, the payment is `failed`; a new key then adds attempt 2 → AC-4, AC-7
- [ ] `select * from audit_logs where entity in ('payment','payment_attempt')` → one row per created payment and attempt, no key or secret in `new_data` → AC-3 (cross child)
- [ ] `pnpm test`, `pnpm test:e2e`, `pnpm openapi:generate` (no diff) in the backend and `pnpm test`, `pnpm build` in the frontend → green → AC-1 to AC-9

### Acceptance-criteria coverage
- AC-1 covered by the 201 steps · AC-2 no amount, not payable steps · AC-3 same key, reuse and key steps · AC-4 new key, failed then retry steps · AC-5 Stripe page and currency steps · AC-6 other customer and staff steps · AC-7 timeout and no key steps · AC-8 button, no JavaScript steps · AC-9 covered by the unit and API tests (no test calls Stripe)

## Child 0003 · verified webhook to invoice allocation (row 9)

### UI / manual
- [ ] With the Stripe CLI forwarding (`stripe listen --forward-to localhost:8080/api/v1/webhooks/stripe`) and its secret in `STRIPE_WEBHOOK_SECRET`, pay INV-2026-0001 with test card 4242 4242 4242 4242 → the browser returns to `/payments/<id>`, shows "Waiting for confirmation", then "Payment received" without a manual reload → AC-4, AC-10
- [ ] Open the invoice afterwards → status Paid, outstanding ₹0.00, the Pay button is gone → AC-4
- [ ] Open `/payments/<id>?status=paid` for a pending payment → still "Waiting for confirmation" (the address bar never decides) → AC-10
- [ ] Pay with decline card 4000 0000 0000 0002, or let a session expire (`stripe trigger checkout.session.expired` style) → "The payment did not go through" and a "Try again" link to the invoice → AC-6, AC-10
- [ ] Open another customer's payment id and a random uuid → the same not found page → AC-10
- [ ] Turn JavaScript off on a pending payment → the page is the same server rendered status with a working "Refresh status" link → AC-10
- [ ] Leave a pending payment open for over a minute → "Still processing, this can take a few minutes" appears → AC-10

### Commands
- [ ] `curl -X POST localhost:8080/api/v1/webhooks/stripe -d '{}'` (no signature) → 400 `WEBHOOK_SIGNATURE_INVALID`, and `select count(*) from payment_events` does not grow → AC-1
- [ ] `stripe trigger checkout.session.completed` twice with the same event id (`stripe events resend <id>`) → both 200, one `payment_events` row, one allocation → AC-2
- [ ] Event for an unknown session → 200, outcome `unmatched`; event with another amount → 200, outcome `failed`, `processing_error` `amount_mismatch`, no payment change → AC-8
- [ ] `select outcome, count(*) from payment_events group by 1` and the counter check (`pnpm test:e2e` runs `assertCountersConsistent`) → sums match → AC-4, AC-5, AC-7
- [ ] `GET /api/v1/payments/<id>` as the owner → status, invoice and newest attempt; as another customer → 404; as staff → 403 → AC-10
- [ ] `pnpm test`, `pnpm test:e2e`, `pnpm openapi:generate` (no diff) in the backend and `pnpm test`, `pnpm build` in the frontend → green → AC-1 to AC-11

### Acceptance-criteria coverage
- AC-1 covered by the no signature and spaced body tests · AC-2 resend step · AC-3 rollback test · AC-4 paid steps · AC-5 over allocation test · AC-6 decline and expiry steps · AC-7 late and out of order tests · AC-8 unmatched and mismatch steps · AC-9 the outcome query and audit rows · AC-10 status page steps · AC-11 the real HMAC signing in the API tests

## Child 0004 · roles, permissions and ownership checks (row 10)

### UI / manual
- [ ] Signed in as a customer, open `/admin` and `/staff/payments` → both redirect to `/invoices`, with no 403 page → AC-7
- [ ] Signed in as admin, open `/invoices` → redirects to `/admin`; as staff → redirects to `/staff/payments` → AC-7
- [ ] Each shell shows only its own links (customer: Invoices, Payments; staff: Payments; admin: Overview, Payments, Gateways) → AC-7
- [ ] While signed in as Asha, open Ben's invoice and payment ids → the same not found page → AC-5

### Commands
- [ ] `pnpm db:seed` twice → `select count(*) from permissions` is 9 and `role_permissions` does not grow the second time → AC-1
- [ ] `GET /api/v1/gateways` as admin → 200 with three configs; as staff and customer → 403; with no token → 401 → AC-6
- [ ] `GET /api/v1/audit-logs` as staff → 403, as admin → 200 → AC-2
- [ ] `POST /api/v1/payments` as admin → 403 (only a customer pays) → AC-2
- [ ] `delete from role_permissions` for customer `invoices.read`, then `GET /api/v1/invoices` with the same token → 403 at once; seed again → 200 → AC-2, AC-8
- [ ] Give a staff user one `user_branches` row, then `GET /api/v1/invoices` → only that branch's invoices; a staff user with none → empty list and 404 on detail → AC-4, AC-5
- [ ] `pnpm test:e2e` (the route scan finds every route with exactly one protection and no `RequireRole` under `src/modules`) → green → AC-3
- [ ] `pnpm test`, `pnpm test:e2e`, `pnpm openapi:generate` (no diff) in the backend and `pnpm test`, `pnpm build` in the frontend → green → AC-1 to AC-8

### Acceptance-criteria coverage
- AC-1 seed steps · AC-2 audit, payment and live grant steps · AC-3 the route scan · AC-4 branch steps · AC-5 not found and branch steps · AC-6 gateways step · AC-7 redirect and link steps · AC-8 live grant step and the matrix test

## Child 0005 · branches and staff provisioning (row 11)

### Commands
- [ ] As admin, `POST /api/v1/branches` `{ "code": "MAIN", "name": "Main" }` → 201; the same code again → 409; code `bad code` → 400 → AC-4
- [ ] `PATCH /api/v1/branches/<id>` `{ "active": false }` → 200 and `GET /api/v1/branches?active=false` lists it; a body with `code` → 400 → AC-4
- [ ] `POST /api/v1/users` `{ email, password (12+ chars), role: "staff", branchIds: [<MAIN>] }` → 201 with the user and no password anywhere in the answer → AC-1
- [ ] Sign that staff user in, `GET /api/v1/invoices` → only MAIN's invoices; open a branch B invoice → 404 → AC-7
- [ ] `PUT /api/v1/users/<id>/branches` with branch B, then repeat the same two requests with the same token → B's invoices now, MAIN's 404 → AC-3, AC-7
- [ ] `role: "customer"` → 422 `ROLE_NOT_ALLOWED`; staff with `branchIds: []` → 422; admin with branches → 422; unknown branch → 404 `BRANCH_NOT_FOUND`; inactive branch → 409 `BRANCH_INACTIVE`; a taken email in other letter case → 409 → AC-1, AC-2
- [ ] `GET /api/v1/users?role=staff` → staff only with their branch ids; customers never listed → AC-5
- [ ] `POST /api/v1/auth/register` with `"role": "admin"` or `"branchIds": []` → 400 and no new staff or admin row → AC-6
- [ ] Customer and staff tokens on every route above → 403; no token → 401 → AC-6
- [ ] `select action, entity, actor from audit_logs where entity in ('user','branch')` → one row per change, no email or password in `new_data` → AC-7
- [ ] `pnpm test`, `pnpm test:e2e`, `pnpm openapi:generate` (no diff) in the backend and `pnpm api:sync`, `pnpm api:generate`, `pnpm typecheck` in the frontend → green → AC-1 to AC-7

### Acceptance-criteria coverage
- AC-1 create and role steps · AC-2 branch rule steps · AC-3 replace step · AC-4 branch steps · AC-5 list step · AC-6 register and 403 steps · AC-7 scope, move and audit steps
