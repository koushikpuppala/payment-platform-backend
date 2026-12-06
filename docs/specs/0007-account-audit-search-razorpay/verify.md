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
