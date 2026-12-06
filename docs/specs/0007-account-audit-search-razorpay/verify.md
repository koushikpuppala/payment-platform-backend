# Verify: audit trail, account recovery, staff search and Razorpay · spec 0007 · updated 2026-12-06
_Steps derived from the spec 0007 acceptance criteria, one section per child (one row each). `/check verify` runs these; `/test` locks the durable ones._

## Child 0001 · audit trail for security and payment events (row 13)

### Commands
- [ ] `pnpm db:migrate:deploy`, then `select enumlabel from pg_enum e join pg_type t on t.oid = e.enumtypid where t.typname = 'AuditAction' order by enumsortorder` → the three old values then the eight new ones → AC-1
- [ ] Register a user and sign in, then `select action, entity, actor from audit_logs order by created_at` → `create user`, `sign_in session`, `sign_in session`, each actor `user:<id>`; a wrong password adds nothing → AC-4
- [ ] `POST /api/v1/auth/logout` with a live refresh token → one `sign_out` row; the same token again, and an unknown token → no new row → AC-8
- [ ] Refresh once, wait past `REFRESH_REUSE_GRACE_SECONDS`, replay the old refresh token → 401 and a `sign_out` row with `reason: reuse_detected` → AC-9
- [ ] Pay an invoice (fake or Stripe test), then `select entity, old_data->>'status', new_data->>'status' from audit_logs where entity like 'payment%'` → a row for creation, `created` to `pending`, and the webhook changes; force a timeout and see attempt and payment `failed` rows → AC-5
- [ ] `GET /api/v1/audit-logs?actor=user:<id>` and `?action=SIGN_IN` as admin → filtered pages; staff and customer → 403; `?action=nope` → 400 → AC-6
- [ ] `grep -ci` the audit file and `select count(*) from audit_logs where new_data::text ilike '%@%'` for the test password, a token, a hash and the email → none found → AC-3, AC-7
- [ ] `pnpm test`, `pnpm test:e2e`, `pnpm openapi:generate` (no diff) in the backend and `pnpm api:sync`, `pnpm api:generate`, `pnpm typecheck` in the frontend → green → AC-1 to AC-9

### Acceptance-criteria coverage
- AC-1 enum step · AC-2 and AC-3 redaction test and leak step · AC-4 register and sign in step · AC-5 payment step · AC-6 read step · AC-7 leak step · AC-8 logout step · AC-9 reuse step

## Child 0002 · account recovery and session security (row 12)

### UI / manual
- [ ] Register a customer, open Mailpit on http://localhost:8025, open the link, press "Verify my email" → "Email verified"; the notice on `/invoices` is gone → AC-1, AC-2, AC-11
- [ ] Open the link again → "This link is not valid any more" and the same for an old or made up token → AC-2
- [ ] `/forgot-password` with a known and an unknown address → the same confirmation both times; only the known one gets a mail → AC-4
- [ ] Open the reset mail link, choose a new password → every other browser is signed out, the old password fails, the new works; the link a second time fails → AC-5
- [ ] On `/account` change the password with a wrong current one → a message under that field; with a right one → other devices signed out, this one stays → AC-6
- [ ] "Sign out of all devices" → back on sign in, and a second browser is signed out too → AC-7
- [ ] Five wrong passwords, then the right one → still the same sign in error; after 15 minutes it works → AC-8
- [ ] With JavaScript off, repeat the forgot and reset flows → they still work → AC-11

### Commands
- [ ] `PATCH /api/v1/users/<staff id>/status` `{ "status": "SUSPENDED" }` as admin → 200, the staff token stops working at once; own id and the last admin → 422; a customer id → 404 → AC-9
- [ ] `select action, entity, actor from audit_logs where action in ('password_reset','password_change','sign_out_all','account_lock','email_verify','user_status_change')` → one row per change, no email, token or hash in `new_data` → AC-1
- [ ] `pnpm test`, `pnpm test:e2e`, `pnpm openapi:generate` (no diff) in the backend and `pnpm typecheck`, `pnpm test`, `pnpm build` in the frontend → green → AC-1 to AC-13

### Acceptance-criteria coverage
- AC-1 to AC-3 and AC-13 verify steps · AC-4 and AC-5 forgot and reset steps · AC-6 change password step · AC-7 sign out step · AC-8 lock step · AC-9 suspend step · AC-10 rate limits (unit test) · AC-11 UI steps · AC-12 the API tests

## Child 0003 · staff payment search and failure review (row 14)

### UI / manual
- [ ] Sign in as `staff@example.test` (demo seed) and open `/staff/payments` → only payments of that staff user's branches; the table sorts by Created and Status → AC-1, AC-3, AC-7
- [ ] Filter by customer part, invoice number, provider reference, status and "Had a failed attempt", then press Apply → the address bar carries the filters and the list narrows; Clear resets it → AC-2, AC-7
- [ ] Open a payment with a failed attempt → the failure shows in words next to an icon badge, events that failed show "Needs attention" first → AC-4, AC-5, AC-7
- [ ] Open a payment id from another branch, and a random uuid → the same not found page → AC-4, AC-7
- [ ] Turn JavaScript off and use the filter form → it still filters → AC-7

### Commands
- [ ] `GET /api/v1/payments?hasFailedAttempt=false`, `?customer=a`, `?limit=101`, `?sort=amount` as admin → 400 each → AC-2, AC-3
- [ ] `GET /api/v1/payments/<id>/review` as a customer → 403; as staff of another branch → 404; response has no `payload` key → AC-4, AC-6
- [ ] `pnpm test`, `pnpm test:e2e`, `pnpm openapi:generate` (no diff) in the backend and `pnpm typecheck`, `pnpm test`, `pnpm build` in the frontend → green → AC-1 to AC-8

### Acceptance-criteria coverage
- AC-1 and AC-3 list steps · AC-2 filter steps · AC-4 review and not found steps · AC-5 flagged events step · AC-6 no payload step · AC-7 UI steps · AC-8 the API and component tests

## Child 0004 · Razorpay gateway (row 15)

### UI / manual
- [ ] Set `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` and `RAZORPAY_WEBHOOK_SECRET` (test mode), restart, and `update gateway_configs set enabled = true, weight = 50 where gateway = 'razorpay'` → an INR invoice's Pay button opens a `rzp.io` page; a USD invoice still opens Stripe → AC-1, AC-2, AC-5, AC-9
- [ ] Pay the test link and point Razorpay's webhook (a tunnel) at `/api/v1/webhooks/razorpay` → `/payments/<id>` goes from "Waiting for confirmation" to "Payment received" and the invoice shows Paid → AC-6, AC-7
- [ ] Switch Razorpay back off in `gateway_configs` → the next INR payment goes to Stripe → AC-5

### Commands
- [ ] `curl -X POST localhost:8080/api/v1/webhooks/razorpay -d '{}'` with no signature, and with a wrong one → 400 `WEBHOOK_SIGNATURE_INVALID`, and `payment_events` does not grow → AC-6
- [ ] Unset `RAZORPAY_WEBHOOK_SECRET` and send any signature → 400 (it fails closed) → AC-6
- [ ] Send the same signed body twice, the second with a different `X-Razorpay-Event-Id` → both 200, one `payment_events` row → AC-6
- [ ] A signed `payment_link.paid` with a lower `amount_paid` → 200, event outcome `failed` with `amount_mismatch`, no payment change → AC-6, AC-7
- [ ] `select gateway, routing_snapshot from payment_attempts order by created_at` → `razorpay` with `inr_razorpay_enabled`, `stripe` with `default_stripe` → AC-5
- [ ] `pnpm test`, `pnpm test:e2e`, `pnpm openapi:generate` (no diff) in the backend and `pnpm typecheck`, `pnpm test`, `pnpm build` in the frontend → green → AC-1 to AC-9

### Acceptance-criteria coverage
- AC-1 and AC-2 link steps and adapter unit tests · AC-3 status page unchanged · AC-4 lookup unit test · AC-5 pick steps and `chooseGateway` test · AC-6 webhook steps · AC-7 paid and mismatch steps · AC-8 the Stripe webhook tests still green · AC-9 allow list test
