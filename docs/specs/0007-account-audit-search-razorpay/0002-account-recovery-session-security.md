# 0002. Account recovery and session security (scope row 12)

## Summary

A customer can verify their email, reset a forgotten password through a mailed link, change their password, and sign out everywhere. Repeated bad sign ins lock the account for 15 minutes. An admin can suspend or reactivate a staff or admin account. Every link is single use, stored only as a hash, and short lived. Mail goes through one `MailService` (nodemailer to Mailpit locally). Basic forms in the frontend. Each security change is audited through child 0001.

## Requirements

**User stories**:
- As a customer, I want to reset my password from my email when I forget it.
- As a customer, I want to sign out of every device if I think someone else has my session.
- As an admin, I want a stolen or misused account suspended at once.
- As a customer, I want to be reminded to verify my email without being stopped from paying.

**Acceptance criteria**:
- **AC-1**: Register creates an `email_verification` token inside its transaction (24 hours, `VERIFY_TOKEN_TTL_HOURS`) and, after the commit, sends the verification mail without waiting for it. A failed send is logged with an outcome code and the user id, never the address, and never fails the request. `GET /auth/me` and the sign in answers carry `emailVerified: boolean` (an optional new field, so the API stays `v1`); `toAuthUser` and its queries select `email_verified_at` for it.
- **AC-2**: `POST /auth/verify-email` (`@AllowAnonymous()`) with `{ token }` (checked only as a string of at most 200 characters, so a malformed token answers `TOKEN_INVALID`, not `VALIDATION_FAILED`) consumes the token with one conditional update (`used_at` is null and `expires_at` is after `Clock` now, and exactly one row must change), sets `users.email_verified_at` from `Clock`, and writes an `email_verify` audit row with actor `user:<id>`, all in one transaction, and answers 200. An unknown, used, expired or voided token answers `400 TOKEN_INVALID`, the same body for every reason. Opening the link does not verify anything by itself: the page shows a button that posts the token (so a mail scanner that fetches links cannot burn it).
- **AC-3**: `POST /auth/verify-email/resend` (any signed in user) issues a new token (AC-13) and sends the mail. An already verified user answers `409 EMAIL_ALREADY_VERIFIED`. It is limited to 3 per hour per user, counted in the service as `email_verification` rows in `user_tokens` created within the last hour by `Clock`, and answers `429 RATE_LIMITED` (the throttler runs before the sign in check, so it cannot see the user).
- **AC-4**: `POST /auth/forgot-password` (`@AllowAnonymous()`) with `{ email }` always answers 200 with the same body, whether or not the address exists, and never says which. The answer is sent first. For an active user, the token work (AC-13) and the mail then happen after the answer, without waiting, so the response time shows nothing. A suspended or unknown address creates and sends nothing. A failed send is logged with an outcome code and the user id.
- **AC-5**: `POST /auth/reset-password` (`@AllowAnonymous()`) with `{ token, password }` (token checked as in AC-2) consumes the token conditionally, and in one transaction sets the new Argon2id hash, resets `failed_login_count` and `locked_until`, revokes every session of the user with reason `password_reset`, and writes a `password_reset` audit row with actor `user:<id>`. A token whose user is suspended answers `TOKEN_INVALID`. It does not sign anyone in. The password follows the register rules (12 to 128 code points, never trimmed).
- **AC-6**: `POST /auth/change-password` (any signed in user) with `{ currentPassword, newPassword }` checks the current password (wrong answers `422 CURRENT_PASSWORD_WRONG` and counts toward the lock exactly like a wrong sign in, because a stolen session is otherwise a free guessing oracle), refuses a new password equal to the current one (`422 UNPROCESSABLE`), sets the new hash, voids live `password_reset` tokens, revokes every other session with reason `password_change` and keeps the caller's session, and writes a `password_change` audit row.
- **AC-7**: `POST /auth/logout-all` (any signed in user) revokes every live session of the user, including the caller's, with reason `logout_all`, and writes a `sign_out_all` audit row. The caller's access token stops working on the next request, because every request checks the session row.
- **AC-8**: Login lockout. The order of checks is: lock, then password, then status. (a) After `LOGIN_LOCK_THRESHOLD` (5) consecutive wrong passwords for an account, `locked_until` is set to `Clock` now plus `LOGIN_LOCK_MINUTES` (15). While locked, every sign in for that account, even with the right password and even for a suspended account, answers the same `401 INVALID_CREDENTIALS` as a wrong password and still pays for one Argon2id check (the dummy verify). A wrong password during a lock neither counts nor extends it. (b) Every successful sign in sets the count to 0 and clears the lock, and so does a reset or reactivation. A suspended account that is not locked and gives the right password still answers `403 ACCOUNT_SUSPENDED`, as today. (c) The count and the lock are changed with one raw SQL statement with `RETURNING` (no read then write), with `Clock` passed in as a parameter and no SQL `now()`: the count is `failed_login_count + 1`, or 1 when an earlier lock has already passed. The statement that returns a count equal to the threshold set the lock, and only that one writes the `account_lock` audit row, in the same transaction, with actor `anonymous` and entity the user. Two parallel wrong guesses cannot both pass the threshold. A wrong password for a known email does a little more work (one update) than for an unknown one. That small difference is accepted next to the Argon2id time.
- **AC-9**: `PATCH /api/v1/users/:id/status` (permission `users.manage`) with `{ status }` (`ACTIVE` or `SUSPENDED`) changes a staff or admin user's status. A customer id answers `404` (customers are not in the list API, and suspending customers is a follow up). An admin changing their own status answers `422 UNPROCESSABLE`, and so does any change that would leave no active admin. Setting the status a user already has answers 200 and writes nothing. Suspending revokes every session with reason `admin`, voids live `password_reset` tokens, and writes a `user_status_change` audit row. Reactivating clears the lock (count 0, `locked_until` null) and writes the same row. A suspended user's next request answers 401 (existing behaviour of `AccessTokenGuard`).
- **AC-10**: Rate limits follow the existing pattern in `AUTH_LIMITS` (five new names, and `authLimits.spec.ts`, which asserts the exact list, is updated): forgot password 5 per 15 minutes per IP (`forgotIp`) and 3 per hour per email (`forgotEmail`), reset password 10 per 15 minutes per IP (`resetIp`), verify email 20 per 15 minutes per IP (`verifyIp`), change password 10 per 15 minutes per IP (`changePasswordIp`). All answer `429 RATE_LIMITED`. Resend is counted in the service (AC-3).
- **AC-11**: Frontend: pages `/forgot-password`, `/reset-password?token=`, `/verify-email?token=` (in the auth shell, open to signed out visitors) and `/account` (customer shell, for customers) with a change password form and a "Sign out of all devices" button. That button's server action calls `logout-all`, clears both cookies and redirects to sign in. The reset and verify pages send `Referrer-Policy: no-referrer`, and the token query is kept out of the Next request log. Customer pages show a "Verify your email" notice with a resend button while `emailVerified` is false. All forms work without JavaScript, use zod on the server action, never echo a password and never put a token in a log line or a return value.
- **AC-12**: Tests read the mailed token from a captured in memory transport (never from the database), cover each case above, and prove that a link works once, that a reset ends every session, that the lock behaves under parallel wrong guesses, that a reset token issued before a suspension or password change stops working, and that forgot password answers the same status and envelope (ignoring `requestId` and `timestamp`) for a known and an unknown address. One test scans every `audit_logs` row and the audit file after a reset for the password, the token, the hash and the email.
- **AC-13**: Issuing a token locks the user row (`FOR NO KEY UPDATE`), voids the live token of that type (sets its `used_at`), and inserts the new one, in one transaction, so two parallel requests leave exactly one live token and never a 500 from the `user_token_live_unique` index (a unique violation is caught as a fallback and answers like the winner). Consuming a token is the conditional update of AC-2. The comment in `userToken.prisma` that says a new token deletes the old one is corrected to say it voids it.

## Decision

**Chosen option**: Option 1, single use hashed tokens in the existing `user_tokens` table, sent by `nodemailer` through one `MailService`, with the account lock on the existing `users` columns.

**Implementation skills**: `nestjs-production` (`nestjs/agent-skills`, `.claude/skills/nestjs-production/`) · `prisma-client-api` (`prisma/skills`, `.claude/skills/prisma-client-api/`) · `openapi-swagger-nestjs` (`davidcastagnetoa/skills`, `.claude/skills/openapi-swagger-nestjs/`) · `amazon-ses` (`aws/agent-toolkit-for-aws`, `.claude/skills/amazon-ses/`, background only)

Rejected: signed JWT links (cannot be voided or made single use without a table anyway); sending mail inside the request and waiting (a slow mail server would slow every forgot password, and the wait would leak whether the address exists); lock by IP only (a slow spread guess gets through).

## Feature design

**Data model sketch**: no change. Uses `user_tokens` (`type`, `token_hash` unique, `expires_at`, `used_at`, one live token per user and type by the partial unique index), `users` (`email_verified_at`, `failed_login_count`, `locked_until`, `password_hash`, `status`) and `sessions` (`revoked_at`, `revoked_reason`) from spec 0002.

**State transitions**:
- Token: live (`used_at` null, not expired) to used (`used_at` set), or to voided by a newer token of the same type (`used_at` set too). An expired token is simply never accepted.
- Session: live to revoked, with the reason `logout_all`, `password_change`, `password_reset` or `admin`.
- Account lock: no lock, then locked until a time, then free again by passing time, a correct sign in, or a reset.

**API surface**:

| Endpoint | Method | Key inputs | Key outputs | Auth | Key errors |
| --- | --- | --- | --- | --- | --- |
| `/api/v1/auth/verify-email` | POST | `token` | empty | service key only | 400 `TOKEN_INVALID`, 429 |
| `/api/v1/auth/verify-email/resend` | POST | none | empty | signed in | 409, 429 |
| `/api/v1/auth/forgot-password` | POST | `email` | empty, same for every address | service key only | 400, 429 |
| `/api/v1/auth/reset-password` | POST | `token`, `password` | empty | service key only | 400 `TOKEN_INVALID`, 429 |
| `/api/v1/auth/change-password` | POST | `currentPassword`, `newPassword` | empty | signed in | 400, 422, 429 |
| `/api/v1/auth/logout-all` | POST | none | empty | signed in | 401 |
| `/api/v1/users/:id/status` | PATCH | `status` | the managed user | `users.manage` | 404, 422 |

**Value sourcing**:

| Action | Value produced or displayed | Source |
| --- | --- | --- |
| Create token | the raw token | 32 random bytes, base64url, shown only in the mail |
| Create token | `token_hash` | SHA 256 hex of the raw token |
| Create token | `expires_at` | `Clock` now plus the TTL setting |
| Check token | now | `Clock` |
| Send mail | the link | `APP_BASE_URL` plus `/verify-email?token=` or `/reset-password?token=` |
| Send mail | the recipient | the user's stored email |
| Lock | `locked_until` | `Clock` now plus `LOGIN_LOCK_MINUTES` |
| Lock | the count | the SQL expression `failed_login_count + 1`, or 1 when a lock has already passed; the statement returning the threshold wrote the lock |
| Audit | the actor | `user:<id>` for verify, reset and change password, `anonymous` for the lock |
| Resend limit | recent sends | `user_tokens` rows of type `email_verification` for the user created in the last hour (`Clock`) |
| Revoke | reason | fixed by the route (`logout_all`, `password_change`, `password_reset`, `admin`) |
| `emailVerified` | the flag | `users.email_verified_at is not null` |
| Banner | whether to show it | `emailVerified` from `/auth/me` |

**Key invariants**: a raw token is never stored, logged or returned by an API; a link works once; one live token per user and type; a reset or password change always revokes sessions; the answer to forgot password and to a locked sign in never reveals whether an address exists or is locked.

**Security model**: tokens are 256 bits, compared by hash lookup, 24 hours or 30 minutes. Passwords are hashed with the existing Argon2id service. The mail body never contains a password. Rate limits as in AC-10. Compliance: an email address is personal data, so it never appears in a log or audit row. A mail goes only to the address on the account.

**Configuration required**: the SMTP settings, TTLs and lock numbers in the umbrella.

**Critical test scenarios**:
- Happy path: register, read the mail, verify, `emailVerified` is true, verifies **AC-1**, **AC-2**
- Reset: forgot, read the mail, reset, every old session is dead, old password fails, new works, verifies **AC-4**, **AC-5**
- Single use and expiry: the same link twice, a link after `TestClock` moves past its TTL, a voided older link, verifies **AC-2**, **AC-5**
- No leak: forgot password for a known and an unknown address answers byte for byte the same, verifies **AC-4**
- Lockout: five wrong tries lock, the right password during the lock still answers 401 (also for a suspended user), a wrong try during the lock does not extend it, after 15 minutes it works, five parallel wrong tries set exactly one lock and one audit row, a wrong current password counts, verifies **AC-6**, **AC-8**
- Sessions: change password keeps the caller and ends the others, logout all ends the caller too, verifies **AC-6**, **AC-7**
- Admin: suspend ends sessions and blocks sign in, cannot suspend self or the last admin, voids a live reset token, verifies **AC-9**
- Races: two parallel forgot password requests leave one live token, two parallel uses of one token succeed once, verifies **AC-13**
- Frontend: forms, hidden token, notice and resend, no JavaScript path, axe, verifies **AC-11**

## Build plan

1. Backend: `MailService` (nodemailer transport behind an injection token, plain text and simple HTML templates, a failure only logs), the SMTP settings, and the in memory capture transport used by tests, satisfies **AC-1**, **AC-12**
2. Backend: `TokenLinkService` (issue under the user row lock, void older, consume with one conditional update, `Clock` for all times) in the auth module, and the corrected `userToken.prisma` comment, satisfies **AC-1** to **AC-5**, **AC-13**
3. Backend: verification at register, `verify-email` and `resend`, `emailVerified` on `AuthUser`, satisfies **AC-1** to **AC-3**
4. Backend: `forgot-password` and `reset-password` with session revocation and the audit rows, satisfies **AC-4**, **AC-5**
5. Backend: `change-password` and `logout-all` through `SessionService`, satisfies **AC-6**, **AC-7**
6. Backend: the login lock with one conditional SQL statement and the `account_lock` row, satisfies **AC-8**
7. Backend: `PATCH /users/:id/status` and the five new `AUTH_LIMITS` entries with their spec, satisfies **AC-9**, **AC-10**
8. Backend: API tests for every scenario above, regenerate `openapi.json`, satisfies **AC-1** to **AC-10**, **AC-12**
9. Frontend: the three auth pages and their server actions, satisfies **AC-11**
10. Frontend: `/account` with change password and sign out of all devices, and the verify notice with resend, with tests and axe, satisfies **AC-11**

## Consequences

**Positive**: standard account safety with no new tables; every change is audited; tokens cannot be replayed.

**Negative / tradeoffs**: mail is fire and forget until the outbox exists (row 18); the lock lets someone lock out a known email on purpose for 15 minutes; staff and admin have the API but no screens; links carry the token in the address, so the pages stop the Referer header and the log keeps the query out, but a proxy outside this repo may still log it.

**Neutral**: the verification flag changes no behaviour, so existing sign in and payment paths are unchanged. The demo seed sets `email_verified_at` on its users so they see no notice.

## Follow-up

- [ ] Move mail sending to the outbox with retries (row 18).
- [ ] Staff and admin account screens (change password, sign out of all devices).
- [ ] Suspending customers (needs a way to find them in the admin API).
- [ ] A signed in "my sessions" list with single session revoke (the `sessions` table already has what it needs).
