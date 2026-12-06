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
