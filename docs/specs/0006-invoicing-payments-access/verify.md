# Verify: invoices, payments and access · spec 0006 · updated 2026-12-06
_Steps derived from the spec 0006 acceptance criteria, one section per child (one row each). `/check verify` runs these; `/test` locks the durable ones._

## Child 0001 · customer invoices (row 7)

### UI / manual
- [ ] Seed with `SEED_DEMO_DATA=true`, sign in as `asha@example.test`, open `/invoices` → INV-2026-0001 and INV-2026-0003 show, newest issued first → AC-1, AC-7
- [ ] Click the Due header, then filter Status to Paid → the address bar changes and only INV-2026-0003 shows → AC-1, AC-7
- [ ] Open INV-2026-0001 → two items, total and outstanding both ₹17,000.00; open the paid invoice → outstanding ₹0.00 → AC-2, AC-3
- [ ] While signed in as Asha, open Ben's invoice id and a random uuid → both show the same not found page, no data → AC-2, AC-8
- [ ] Sign in as `ben@example.test` after clearing his invoices (or a customer with none) → empty state "No invoices yet" → AC-7
- [ ] Stop the backend, load `/invoices` → the retry state shows, and Try again reloads → AC-7
- [ ] Vary the money: open the USD invoice (INV-2026-0002 for Ben) → amounts show in dollars, not rupees → AC-2 (value sourcing: currency)

### Commands
- [ ] `GET /api/v1/invoices` with a staff and with an admin token → 403; with no token → 401 → AC-4
- [ ] `GET /api/v1/invoices?sort=total` and `?status=nonsense` and `?limit=101` → 400 each → AC-1
- [ ] `pnpm db:seed` twice with demo data on → the second run changes no row counts, and `assertCountersConsistent` passes → AC-5
- [ ] `NODE_ENV=production SEED_DEMO_DATA=true pnpm db:seed` → refuses with a clear message → AC-5
- [ ] `SEED_ADMIN_EMAIL` set with a password under 12 characters → the seed stops with a clear message; with a valid one it creates one admin once → AC-9
- [ ] `pnpm openapi:generate` → no diff against the committed `openapi.json` → AC-6
- [ ] `pnpm test`, `pnpm test:e2e` (backend) and `pnpm test`, `pnpm build` (frontend) → all green → AC-1 to AC-9

### Acceptance-criteria coverage
- AC-1 covered by the list, sort and filter steps and the 400 step · AC-2 detail, not found and USD steps · AC-3 paid and open outstanding steps · AC-4 role step · AC-5 seed twice and production steps · AC-6 openapi step · AC-7 list, empty, retry steps · AC-8 not found step · AC-9 admin seed step
