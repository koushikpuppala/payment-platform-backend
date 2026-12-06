# Review, feat/email-password-sign-in, 2026-12-05

**Reviewed by**: claude-opus-5-5 (fresh reviewer; author on the main session model)
**Scope**: 91 files (62 source, 24 tests, plus docs), uncommitted working tree against HEAD (row 5 commits, `.claude/`, `skills-lock.json`, `docs/.agent-cache`, `dist/` and the `vitest.config.ts` edit are out of scope)
**Verdict**: Changes requested

## Summary

The change adds email and password sign in per spec 0005: Argon2id passwords, an HS256 access JWT with `iat` and `exp` from an injectable `Clock`, single use refresh tokens stored as SHA 256 hashes and rotated with one conditional `updateMany`, a grace window and reuse revoke, a global `AccessTokenGuard` that reads the session and user on every request, a trusted context middleware that believes forwarded headers only with the service key, and four named rate limits. The core security logic is correct. I traced refresh against parallel refresh, refresh against logout in both orders, reuse after the grace window, suspension, idle expiry and the 30 day cap, and none of them misbehave. The tests are unusually thorough. The one issue I would fix before GA is that the IP rate limits key on the full IPv6 address, so any attacker with an IPv6 /64 gets unlimited register and sign in budgets. The rest are minors and nits.

## Major

### 🟠 IP rate limits key on the full IPv6 address, so one /64 has unlimited register and sign in budgets, `src/common/guards/throttler.guard.ts:21` (and `src/common/middlewares/trustedContext.middleware.ts:33`)

**Problem**: `getTracker` returns `req.context.clientIp` exactly as given. The middleware accepts any `isIP` value, IPv6 included (the unit spec checks that IPv6 is accepted). The `register` (5 per hour), `loginIp` (10 per 15 minutes) and `refresh` (60 per minute) limits, and the `default` and `write` limits, therefore count per /128 address. A single host normally owns a whole /64 (2^64 addresses): a cheap VPS, a home connection with a delegated prefix, or a mobile carrier.

**Failure scenario**: An attacker on a VPS with a /64 sends requests through the Next app, picking a new source address from the prefix each time. Next forwards the rightmost `x-forwarded-for` (the address the edge proxy saw) with the service key, the backend trusts it, and every request starts a fresh bucket. Result: (a) unlimited account creation, with no email verification until row 12; (b) password spraying (one common password across thousands of known emails). `loginEmail` cannot stop spraying because each email is tried only once or twice, and `loginIp` was the control meant to stop it. AC-13 says "per client IP", and for IPv6 a client is a /64, not a /128.

**Suggested fix**: In `getTracker`, or once in the middleware as a separate `rateLimitKey`, turn an IPv6 address into its /64 prefix (and an IPv4 mapped `::ffff:a.b.c.d` into plain IPv4) before using it as a tracker. Keep the full address for `sessions.ip_address` and the audit log. Add a unit test in which two addresses in one /64 share a bucket. Record the rule in spec 0005's Value sourcing row "Rate limits | client IP".

## Minor

### 🟡 Production accepts the public `.env.example` secret, `src/config/configuration.ts:71`

**Problem**: `assertSafeForProduction` checks only the length. The shipped development value `dev-only-access-secret-change-me-0123456789abcdef` is 48 bytes, so it passes. The documented first step is `cp .env.example .env`.

**Failure scenario**: An operator deploys with the copied file. Anyone who has one real access token (for example from a Next log line or a leaked request dump) can sign a new one with the same `sub` and `sid` and an `exp` far in the future. It keeps working until that session is revoked or reaches its idle expiry, well beyond the 15 minute lifetime. The per request session check limits the damage (a forger still needs a live `sid` for that `sub`), which is why this is minor.

**Suggested fix**: Also refuse, in production, any secret that contains `dev-only`, `change-me`, `placeholder` or `e2e-only`, or that equals the `.env.example` value. Add a `configuration.spec.ts` case for it.

### 🟡 `loginEmail` counts requests that carry no service key, so it can lock a victim out, `src/common/common.module.ts:86`

**Problem**: `AppThrottlerGuard` runs before `ApiKeyGuard`, and the `loginEmail` tracker reads `body.email` from any caller. A request with no key, or a wrong one, still adds to the victim's email bucket before the 401.

**Failure scenario**: If the backend port can be reached directly (the Docker run line publishes 8080), anyone can send 10 bodies with `{ "email": "victim@x" }` every 15 minutes, without the key, and the real user's sign in through Next answers 429 for as long as this continues. Locking out by email is partly inherent to a per email limit, but there is no reason a caller who failed the service key check should be able to spend the budget.

**Suggested fix**: Skip `loginEmail` (and, if you agree, the other named limits) when `req.context.trusted` is false. Untrusted callers are already limited per socket address by `default`/`loginIp` and then refused by the key guard. Add one case to `rateLimit.e2e-spec.ts`.

### 🟡 `pnpm db:seed` cannot run in the production image, but the docs say to run it there, `package.json:31`, `AGENTS.md:106`

**Problem**: The script is `nest build && node dist/seed.js`. The runner image has neither pnpm nor the Nest CLI (the Dockerfile prunes dev dependencies and drops the tooling stage). AGENTS.md and the README tell operators to run `pnpm db:seed` once on every database, including production.

**Failure scenario**: On a fresh staging or production database, register answers 500 (the customer role is missing) until someone works out that only `node dist/seed.js` works inside the container.

**Suggested fix**: Document `docker run ... payment-platform-backend node dist/seed.js` (or `docker exec`) as the production command. Optionally, have `entrypoint.sh` run the idempotent seed after `prisma migrate deploy` behind a flag like `RUN_MIGRATIONS`.

### 🟡 The dummy hash is not tied to `COST`, so a future cost change silently reopens the timing oracle, `src/modules/auth/password.service.ts:9-14`

**Problem**: `DUMMY_HASH` hard codes `m=19456,t=2,p=1`. If `COST` is raised (the spec follow up "hash upgrade on sign in" expects that), unknown emails are still verified at the old, cheaper cost and answer measurably faster than known ones. AC-4 is then broken and no test fails.

**Suggested fix**: Add a unit test that `DUMMY_HASH` begins with the PHC prefix built from `COST`, or compute the dummy once at module start with `hash(randomBytes(32), COST)`.

### 🟡 The e2e `createSession` helper defaults to `admin`, `test/helpers/signIn.ts:41`

**Problem**: Every existing and future e2e test that calls `createSession(app)` without options runs as the most privileged role. AGENTS.md tells later rows (invoices, payments, refunds) to use this helper.

**Failure scenario**: Row 10 adds permission guards, and a route that wrongly lets a customer through still passes its happy path tests, because those tests sign in as admin. A missing ownership or permission check slips through on a payment platform.

**Suggested fix**: Default to `customer` (least privilege) and pass `{ role: 'admin' }` explicitly where needed (for example in the audit e2e tests).

## Nits

- ⚪ `src/common/openapi/decorators/apiStandardErrors.decorator.ts:38`: the anonymous 403 wording "The API key is wrong" is inaccurate: a wrong key is a 401 (`UnauthorizedException`). Logout can never answer 403 at all.
- ⚪ `src/common/guards/accessToken.guard.ts:36-40`: `@RequireRole` is silently ignored on a `@Public()` or `@AllowAnonymous()` route or class. Worth a one line comment, or a thrown error at startup, before row 10 adds more role checks.
- ⚪ `src/modules/auth/session.service.ts:194-206`: the grace answer issues an access token even when its `updateMany` changed 0 rows (revoked in between). It does no harm because the guard refuses the token, but checking `count` and answering `INVALID_REFRESH_TOKEN` would be cleaner.
- ⚪ `src/modules/auth/password.service.ts:23,29`: a password containing lone surrogates (`\uD800` in JSON) becomes U+FFFD when passed to the native hasher, so distinct inputs collapse to one. Consider refusing `!value.isWellFormed()` in `IsPasswordLength`.
- ⚪ `src/modules/auth/dto/register.dto.ts:20`: `@Length(1, 100)` counts UTF-16 units, not code points as the password does, and allows control characters and newlines in `name`.
- ⚪ `src/modules/auth/dto/register.dto.ts:37`: the email is lowercased but not NFC normalised, so an NFC and an NFD spelling of one non ASCII local part register as two accounts.
- ⚪ `src/modules/auth/auth.service.ts:77`: `isUniqueViolation` maps any P2002 to `EMAIL_TAKEN`. Checking that `meta.target` names the email index would keep a future unique key from producing a misleading 409.
- ⚪ `src/common/guards/throttler.guard.ts:21`: when both `clientIp` and `req.ip` are empty, every such request shares the bucket `''`.
- ⚪ `src/common/middlewares/trustedContext.middleware.ts:36`: `x-client-user-agent` is capped at 255 characters only for `sessions`. The audit log and request context take it whole. It comes from trusted Next only, so this is low risk.
- ⚪ `src/seed.ts:17,19`: `console.log` and `console.error` go against the "log through `LoggerService`" rule. That is acceptable for a CLI, but say so in a comment.
- ⚪ `README.md:33` still says `pnpm db:seed  # optional: three example notes`, and `README.md:151` still calls the API key guard a placeholder to be replaced by authentication.
- ⚪ `src/modules/auth/dto/authResult.dto.ts`: `SessionTokens.refreshToken` is nullable in the shared schema, so the frontend types allow `null` after register and login too. A separate `RefreshTokens` schema would make the contract exact.

## Strengths

- Refresh rotation is a single conditional `updateMany` with the reuse lookup as its fallback, so the races (parallel refresh, refresh against logout in either order, reuse after grace) resolve correctly under read committed. Each one has an e2e test.
- The trusted context middleware is small and strict: the same constant time key check as the guard, one `isIP` address only, a request id pattern, and `trust proxy` left off.
- Login enumeration is handled well: one `findUnique`, then a real Argon2id check against a cost matched dummy hash for unknown emails, identical 401 bodies, and suspension revealed only after a correct password.
- `TokenService` writes `iat` and `exp` itself and verifies with `algorithms: ['HS256']` and `clockTimestamp` from `Clock`, so the claim shape is checked and time is fully testable.
- The leak test (`authLeaks.e2e-spec.ts`) captures logger calls before redaction, plus raw stdout and audit rows, and scans them for every email, password, token and hash. This is the right strictness.
- Conventions are followed throughout: arrow functions, types in `src/types`, no `any`, every setting in `Configuration` and `.env.example`, no raw `Date.now()` in time rules.

## Test coverage

Coverage is strong. 24 spec files cover the token service (none, other algorithms, a tampered payload, expiry by the Clock), the guard (every refusal, role from the database, actor), the middleware (trust matrix, list or non IP `x-forwarded-for`, request id pattern), the session expiry math, and the auth service (dummy check, rethrow of other database errors, logs that hold only the outcome). The e2e suites cover rotation, five way parallel refresh, grace, reuse revoke of only that session, a token two rotations old, idle expiry and the 30 day cap with `TestClock`, logout racing refresh, the audit role gate, each named limit with `Retry-After`, the `write` `skipIf` fix, the null envelope, and the leak scan.

What the tests miss:

- Rate limit keying for IPv6 (see the Major).
- A guard that keeps `DUMMY_HASH` and `COST` in step.
- `loginEmail` counting callers without a key.
- A production refusal of the placeholder secret.

The unit specs for `SessionService` cover only `create`, `issueTokens` and the expiry math. The `refresh` and `logout` branches are tested only end to end, which is acceptable here because the e2e suites run against a real PostgreSQL and exercise the conditional updates for real.
