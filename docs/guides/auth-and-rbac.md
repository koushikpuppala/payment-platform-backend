# Sign in, roles and permissions

## Sign in

Email and password for customers, staff and admin. The Next server keeps the tokens in HttpOnly cookies: a 15 minute access token and a single use refresh token (7 days idle, 30 day cap). The API checks the session row and the user on every request, so signing out, suspending a user or changing a role takes effect at once. Passwords are hashed with Argon2id and counted in Unicode code points. Details: [spec 0005](../specs/0005-email-password-sign-in/index.md).

- **Lock.** Five wrong passwords in a row lock the account for 15 minutes. While locked, every sign in answers the same `401 INVALID_CREDENTIALS`, so nothing leaks.
- **Recovery.** Email verification and password reset links are single use, expire (24 hours and 30 minutes), and are stored only as a hash. A reset ends every session. The answer to "forgot password" is the same for every address.
- **Sign out everywhere**, change password (ends the other sessions) and admin suspension (ends all sessions) are supported.
- **Rate limits.** Register, sign in, refresh and the recovery routes have their own limits, on top of the global ones.

## Roles and permission keys

Three roles hold nine permission keys. Keys are read from the database on every request, never from the token, so a changed grant applies on the next request.

| Key | customer | staff | admin |
| --- | --- | --- | --- |
| `invoices.read` | yes | yes | yes |
| `payments.create` | yes | no | no |
| `payments.read` | yes | yes | yes |
| `payments.reconcile` | no | yes | yes |
| `refunds.create` | no | yes | yes |
| `gateways.manage` | no | no | yes |
| `users.manage` | no | no | yes |
| `branches.manage` | no | no | yes |
| `audit.read` | no | no | yes |

A route states its protection with exactly one of `@Public()`, `@AllowAnonymous()`, `@RequirePermission(key)` or `@AnySignedInUser()`. A scan test fails on a route that states none, and the guard refuses such a route at run time.

## Row scope

Permissions say what a role may do. A separate service (`AccessScopeService`) says which rows it may see:

- a customer sees rows of their own customer record,
- staff see rows of the branches they are assigned to (a staff user with no branch sees nothing),
- an admin sees all rows.

A row outside the scope answers `404`, the same as a missing id, so existence never leaks. A missing permission answers `403`. Staff and admin accounts can only be created through the admin API (`POST /users`), never through public registration.

## Frontend

Each protected page declares its role with `requireUser({ roles: [...] })` and a user of another role is redirected to their own landing page. This is a convenience: the API enforces everything. A scan test fails when a protected page does not check the user first. The three areas are `/` customer pages (`/invoices`, `/payments/[id]`, `/account`), `/staff/...` and `/admin/...`.
