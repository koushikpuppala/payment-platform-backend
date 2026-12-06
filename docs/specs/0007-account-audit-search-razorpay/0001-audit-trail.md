# 0001. Audit trail for security and payment events (scope row 13)

## Summary

The audit log today knows only create, update and delete. This child adds event actions for sign in and account security, lets those events be written in the same transaction as the change they describe, masks anything secret before it is stored, and adds the filters an investigator needs on the existing read route. Payment changes from rows 8 and 9 are already audited with `update` rows on `payment` and `payment_attempt`, and this child proves every transition writes one.

## Requirements

**User stories**:
- As an admin, I want to see who signed in, who reset a password and when an account was locked, so I can investigate.
- As an admin, I want every payment and attempt status change on record, so a payment's story can be rebuilt.
- As a developer, I want a secret never to reach the audit table, even if a caller passes one by mistake.

**Acceptance criteria**:
- **AC-1**: A new migration `audit_event_actions` adds these values to the `AuditAction` enum. The database labels are lower case with underscores (`sign_in`), and the Prisma and API spelling is upper case (`SIGN_IN`), so the `action` filter takes `SIGN_IN`. The values: `SIGN_IN`, `SIGN_OUT`, `SIGN_OUT_ALL`, `PASSWORD_CHANGE`, `PASSWORD_RESET`, `EMAIL_VERIFY`, `ACCOUNT_LOCK`, `USER_STATUS_CHANGE`. `CREATE`, `UPDATE` and `DELETE` stay. No table or column changes. (Payment status changes stay `UPDATE` rows on entity `payment` and `payment_attempt`, so a reader filtering on `USER_STATUS_CHANGE` finds user changes only.)
- **AC-2**: `AuditEntry` gains an optional `actor` (a string such as `user:<id>` or `anonymous`). When set, it replaces the request context's actor in both the stored row (`rowFor`) and the audit file line (`lineFor`). This is how a sign in or reset, which has no signed in user yet, still names who did it. No new writer is added: `recordChange` and `recordInTransaction` stay the only ways to write a row.
- **AC-3**: `AuditLogService` passes `oldData` and `newData` through the existing `redact` helper before storing them and before logging the audit line. `SENSITIVE_KEY` gains a `hash` pattern next to password, token, secret, authorization and cookie. A key matching `/e-?mail/i` is also masked, so a stray caller cannot store an address. A masked key is stored as the redacted marker.
- **AC-4**: Register writes a `CREATE user` row (`{ roleName, customerId }`, no email, name or hash) and a `SIGN_IN` row in its transaction. Login writes one `SIGN_IN` row in the transaction that creates the session. The `// Row 13:` markers in `auth.service.ts` are replaced by these calls. A failed sign in writes nothing.
- **AC-5**: Every payment and attempt status change writes one row, and a test drives each transition and counts the rows: payment and attempt creation (row 8), attempt `created` to `pending` (row 8, `saveSession`, which today writes no row, so it gets its own small transaction that calls `recordInTransaction`, then `announce`), attempt `created` to `failed` and payment `pending` to `failed` (row 8, `saveFailure`, which today audits only the attempt, so it adds the payment row), and every webhook change (row 9). A transition with no row fails the test.
- **AC-6**: `GET /api/v1/audit-logs` (permission `audit.read`, already in place from row 10) gains an `actor` filter (exact match on the stored actor) and keeps `entity`, `entityId`, `action`, `requestId`, `from` and `to`. The `action` filter accepts the new upper case values. Only an admin can call it. Staff and customer get 403.
- **AC-7**: The leak rule is tested for this child's rows: one test registers a user, signs in and signs out, then scans every `audit_logs` row and the audit log file lines for the test password, a refresh token, a password hash and the email address. The reset password part of the scan lives in child 0002 AC-12.
- **AC-8**: Sign out writes one `SIGN_OUT` row per revoked session, with actor `user:<id>`, entity `session`. `SessionService.logout` changes from `updateMany` to `updateManyAndReturn` so it knows the session id and user id (the route stays anonymous). An unknown or already revoked token writes nothing and still answers 200.
- **AC-9**: Refresh token reuse detection (`REUSE_DETECTED`, the strongest theft signal) writes one `SIGN_OUT` row with `{ reason: 'reuse_detected' }`, actor `user:<id>`, in the transaction that revokes the session.

## Decision

**Chosen option**: Option 1, add event actions to the existing enum, in the same table.

**Implementation skills**: `prisma-client-api` (`prisma/skills`, `.claude/skills/prisma-client-api/`) · `prisma-cli` (`prisma/skills`, `.claude/skills/prisma-cli/`)

Rejected: one generic `event` action with the name in `new_data` (weaker typing, no database level filter by kind); a separate `security_events` table (a second place to read, a second retention rule, and the admin needs one timeline).

## Feature design

**Data model sketch**: one enum change, no table change.

| Enum | New values | Used for |
| --- | --- | --- |
| `AuditAction` | `sign_in`, `sign_out`, `sign_out_all`, `password_change`, `password_reset`, `email_verify`, `account_lock`, `user_status_change` | the entity is `user` or `session`, the entity id the user or session id |

Row shapes (entity, then what `new_data` may hold; never an email, password, token or hash):
- `sign_in`: entity `session`, id the session id, `{ userId }`, actor `user:<id>`.
- `sign_out`: entity `session`, id the session id, `{ userId, reason }` (`logout` or `reuse_detected`), actor `user:<id>`.
- `sign_out_all`: entity `user`, id the user id, `{ revokedSessions: number }`.
- `password_change`: entity `user`, `{ revokedOtherSessions: number }`.
- `password_reset`: entity `user`, `{ revokedSessions: number }`, actor `user:<id>`.
- `email_verify`: entity `user`, `{}`, actor `user:<id>`.
- `account_lock`: entity `user`, `{ lockedUntil: ISO string, attempts: number }`, actor `anonymous` (an attacker caused it, not the account owner, so the IP and user agent columns carry the lead).
- `user_status_change`: entity `user`, old and new `{ status }`.

**State transitions**: none new. Rows are appended and never changed.

**API surface**:

| Endpoint | Method | Key inputs | Key outputs | Auth | Key errors |
| --- | --- | --- | --- | --- | --- |
| `/api/v1/audit-logs` | GET | existing filters plus `actor` | page of audit rows | `audit.read` | 400, 403 |

**Value sourcing**:

| Action | Value produced or displayed | Source |
| --- | --- | --- |
| Write a row | `actor` | `entry.actor` when set (in the row and the file line), else the request context actor (`user:<id>` after sign in, `api-key` or `anonymous` otherwise) |
| Write a row | `request_id`, `ip_address`, `user_agent` | the request context, as today |
| Write a row | `created_at` | database default (audit time is not a business rule, so `Clock` is not used) |
| Redact | which keys are secret | `SENSITIVE_KEY` in `src/common/utils/redact.ts` (with the new `hash` pattern), plus any key matching `/e-?mail/i` |
| Filter | `actor` | the query value, exact match |

**Key invariants**: a row is written in the same transaction as the change; a refused change writes no row; an audit row is never edited or deleted; no secret reaches the table or the audit file.

**Security model**: read access is `audit.read` (admin only). Writes happen only inside services. The audit file line is built from the same redacted data. Payment data scope: audit rows hold ids and amounts as decimal strings, never card data (none exists here).

**Configuration required**: none (`AUDIT_LOG_ENABLED` already switches the table and file on or off; with it off, no rows are written and the AC-5 and AC-7 tests run with it on).

**Critical test scenarios**:
- Happy path: register and login each write their rows, verifies **AC-4**
- Migration: the enum holds the new values and the old ones, verifies **AC-1**
- Redaction: a service call that passes a `password`, `tokenHash` and `email` key stores the marker, verifies **AC-3**
- Coverage: drive create payment, a timeout, a success, an expiry and a late success, and count rows per transition, verifies **AC-5**
- Read: filter by `actor` and by a new `action`; staff and customer get 403, verifies **AC-6**
- Leak scan: scan all rows and the audit file for the test password, a token, a hash and an email, verifies **AC-7**
- Sign out: one row per revoked session, none for an unknown token; reuse detection writes its row, verifies **AC-8**, **AC-9**

## Build plan

1. Backend: migration `audit_event_actions` and regenerate the client; update `test/dataModel.e2e-spec.ts` and the migration list in `prisma/AGENTS.md`, satisfies **AC-1**
2. Backend: widen `AuditEntry` (`actor`), redact in `AuditLogService.rowFor` and `lineFor`, satisfies **AC-2**, **AC-3**
3. Backend: fill the `// Row 13:` places in `auth.service.ts` (register, login), write the logout and reuse detection rows in `session.service.ts` (`updateManyAndReturn`), satisfies **AC-4**, **AC-8**, **AC-9**
3a. Backend: add the two missing payment audit rows in `payment.service.ts` (`saveSession` in its own small transaction, and the payment row in `saveFailure`), satisfies **AC-5**
4. Backend: `actor` filter on the list query, the `hash` and email redaction patterns, and `openapi.json`, satisfies **AC-3**, **AC-6**
5. Backend: API tests for coverage of payment transitions, redaction, sign out, reuse detection and the leak scan, satisfies **AC-5**, **AC-7** to **AC-9**
6. Frontend: `pnpm api:sync` and `pnpm api:generate` (types only, no screens), satisfies **AC-6**

## Consequences

**Positive**: one timeline of security and payment events behind one permission; the redaction is a safety net, not a convention people must remember.

**Negative / tradeoffs**: sign out writes a row per revoked session, so the table grows with sign in volume (successes only, failures are not written); adding an enum value is a one way migration in PostgreSQL.

**Neutral**: a later `role_change` or `gateway_change` is `update` on entity `user` or `gateway_config` through the same call, so row 17 needs no migration.

## Follow-up

- [ ] Retention for `audit_logs` (an age based purge job) once the table has real volume.
