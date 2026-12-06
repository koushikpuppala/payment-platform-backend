# Auth

## Overview

Email and password sign in for customers, staff and admin ([spec 0005](../../../docs/specs/0005-email-password-sign-in/index.md)). The Next server holds the tokens in HttpOnly cookies and calls these routes; the browser never sees them. The access token is a 15 minute JWT, the refresh token is a random single use string, and every request is checked against the `sessions` table.

## Key files

| File                                       | Owns                                                                                           |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| auth.controller.ts                         | `register`, `login`, `refresh`, `logout` (`@AllowAnonymous()`) and `me`                        |
| auth.service.ts                            | register (one transaction), login (same answer for a wrong password and an unknown email), me  |
| session.service.ts                         | creating sessions, refresh rotation, the grace window and reuse revoke, logout, expiry rules   |
| password.service.ts                        | Argon2id (19 MiB, 2 passes, 1 lane), NFKC, the dummy check for an unknown email                |
| `../../common/auth/token.service.ts`       | signing and checking the access JWT (HS256 only, `iat` and `exp` from `Clock`), refresh tokens |
| `../../common/guards/accessToken.guard.ts` | the per request check of token, session, user and role                                         |

## Conventions

- A refresh token is stored only as its SHA 256 hash. A password is stored only as an Argon2id hash. Neither, nor an email, is ever logged or returned: log an outcome code and the user id (`this.outcome('login_ok', userId)`).
- Rotation is one conditional `updateMany` (`id`, current hash, not revoked, not expired). Zero rows changed means someone else won, so fall through to the previous token check. Never read then write.
- The previous token within `REFRESH_REUSE_GRACE_SECONDS` gets a new access token and `refreshToken: null` (no rotation). After the window it revokes only that session (`REUSE_DETECTED`). A token two rotations old is simply unknown.
- Unknown, expired, revoked and reused refresh tokens all answer `INVALID_REFRESH_TOKEN`. A suspended user is 403 `ACCOUNT_SUSPENDED` and is never rotated.
- Every expiry the API reports (`accessTokenExpiresIn`, `refreshTokenExpiresIn`) is whole seconds counted here from the `Clock`, so Next never mixes its own clock with ours.
- The role comes from the database on every request, never from the token. The token carries `sub`, `sid`, `iat`, `exp` only.
- `@AllowAnonymous()` is not `@Public()`. Register, login, refresh and logout need the service key but no user. Their limits are named with `@AuthThrottle(...)` and the four numbers live in `common/utils/authLimits.ts`.
- A new error code goes in `ERROR_CODES` in the same pull request, then `pnpm openapi:generate`.

## Gotchas

- The `customer` role must exist: run `pnpm db:seed` once on a new database, or register fails with a clear error.
- `AUTH` tests that need a user use `createSession` (`test/helpers/signIn.ts`), not the HTTP routes, so they never meet the sign in limits. Time moves with `TestClock`, passed to `createApp({ clock })`.
- Row 12 builds on this (lockout columns, verification, reset, sign out everywhere). `// Row 13:` comments in `auth.service.ts` mark where the audit writes go.

_Written with spec 0005. Edit freely._
