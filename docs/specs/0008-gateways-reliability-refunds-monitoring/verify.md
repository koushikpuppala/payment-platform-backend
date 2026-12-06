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
