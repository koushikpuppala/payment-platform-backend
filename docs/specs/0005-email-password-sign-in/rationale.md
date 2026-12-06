# 0005. Email and password sign in: rationale

The build spec is [index.md](index.md). This file holds the reasoning and the evidence behind it. `/develop` does not read it.

## Context

> ⚠️ Premise note: This spec has us write session handling ourselves (refresh token rotation and reuse detection). That is the known failure pattern of reinventing auth, and each of rotation, reuse handling and cookie settings is a possible account takeover if it is wrong. The usual right answer is a proven library. One now exists (`@nestjs/authentication` 1.0.0, published the day before this spec), and we still chose to build on the thin first party JWT module, for three reasons: the package needs its own refresh token table, it drops the reuse grace window you chose, and it is one day past its first stable release. The risk is limited by keeping the code small (one service plus two helpers), testing every attack listed in the spec, requiring a fresh model review (this row is GA), and revisiting the package later (a Follow up). Second note: this feature assumes the roles and permissions model of row 10, which has no spec yet. The `admin` check on the audit log is a stopgap, and every other role rule waits for row 10.

The platform takes real payments, so sign in is the front door to money. Spec 0001 already fixed the shape: the browser talks only to the Next.js server, which keeps the tokens in HttpOnly cookies and refreshes them in `proxy.ts`, while the backend issues short access tokens and rotating refresh tokens and keeps the template's API key as the Next to backend service key. Spec 0002 already built the `users`, `customers`, `roles` and `sessions` tables (a session row holds the refresh token hash, the previous hash for reuse detection, `rotated_at`, expiry and revoke fields). Spec 0001 left four things open for this spec: token secret and lifetimes, cookie names, the reuse grace window, and the exact shape of the forwarded identity headers.

The template's only guard today is `ApiKeyGuard`, and its own comment says to replace it with real authentication. Other forces: parallel requests from one browser (two tabs, or a page and a prefetch) can send the same refresh token at nearly the same moment; the rate limiter keys on the caller's IP, which today is always the Next server's address; Next 16 with Cache Components requires the root layout to read no cookie, so any user data must sit inside a `Suspense` boundary; and the two day budget means every extra table, package or moving part has a real cost. The workflow tier for this row is GA, which means a verify run, tests, a fresh model review and docs follow the build.

Not deciding leaves rows 7 to 22 with no way to know who is calling, and the first real payment would run with the service key alone.

Compliance: no card data reaches this feature (payment details stay with the gateways). Email and name are personal data. The platform handles payments, so the feature follows the OWASP password and session guidance (named in the References) and keeps secrets out of logs.

## Options considered

### Option 1: `@nestjs/jwt` plus our own auth service on the existing `sessions` table

Sign a 15 minute JWT with `@nestjs/jwt`, store a hashed rotating refresh token in the `sessions` row from spec 0002, hash passwords with `@node-rs/argon2`, and write the rotation, grace and reuse logic as one small service backed by single statement database updates.

**Pros**:
- Matches the reviewed spec 0002 table exactly, so there is no migration.
- Supports the 10 second grace window that parallel requests from the Next server need.
- Argon2id (chosen in spec 0001) with no adapter code.
- Few moving parts: one service, two helpers, one guard.

**Cons**:
- We own security critical code, so it needs careful tests and a fresh model review.
- No ready made store contract test, so we write the race tests ourselves.

### Option 2: `@nestjs/authentication` 1.0.0 with a Prisma refresh token store

Use NestJS's own sign in package for tokens (`TokenService`), with a `RefreshTokenStore` written against Prisma, and plug Argon2id in ourselves.

**Pros**:
- Rotation, family revoke on reuse and a `validate()` on every request come built in.
- It ships a contract test for the stores we would write.
- First party, so it follows NestJS releases.

**Cons**:
- Its store keeps one row per refresh token with a `family_id`, so it needs a new migration and leaves the `sessions` table mostly unused.
- A reused token revokes the whole family at once. Its docs say two refreshes of one token count as reuse, so the grace window would have to be hand written into the store or dropped.
- Passwords default to scrypt, while spec 0001 chose Argon2id.
- Published 2026-12-04 as 1.0.0, so there is no track record yet, and most of its surface (sessions, two factor, magic links) would sit unused.

### Option 3: A hosted auth provider

Let a managed service store users and passwords and issue tokens.

**Pros**:
- No password handling and no token code of our own.
- Recovery and verification flows come with it.

**Cons**:
- Spec 0002's users and sessions tables, and the ownership checks of rows 7 to 21, need local user ids and sessions, so we would keep the tables anyway and sync them.
- It puts an outside service in the sign in path of a payment platform and adds a cost and an account to manage.
- The assignment brief asks for the data model and auth to be part of the deliverable.
- I did not research current providers for this spec, so no product is recommended or ruled out by name.

### Option 4: `jose` directly with our own guard

Same design as Option 1 but signing with the `jose` library instead of the first party Nest module.

**Pros**:
- A small, standards focused library that is ESM first.

**Cons**:
- No Nest module wrapper, so the secret and lifetime settings need more glue.
- Nothing gained over `@nestjs/jwt` for HS256 tokens, and `AGENTS.md` asks to check first party packages first.

## Rationale

Option 1 fits the forces. The `sessions` table already encodes the design (one row per login, current and previous hash, rotation time), it was reviewed in spec 0002, and the engineer confirmed it needs no change. The 10 second grace window is the part that matters most in practice: the Next server will sometimes send the same refresh token twice at once, and a strict reuse rule would sign real customers out. Option 2 would give up both the table and the window to gain code we can write in a few hundred lines, and a package one day past 1.0 is a poor base for the front door of a payment system. The risk of our own security code is real, which is why it is kept small, why every attack is a named test, and why a fresh model review is required.

Choices made on the engineer's answers, and the reason for each:
- **Per request session check on a short JWT** over a JWT only or an opaque token: sign out, suspension and role changes must apply at once on a payments site. The check is one indexed read by primary key and is not cached, because the Redis cache fails open. The JWT form lets Next read the expiry in `proxy.ts` without calling the backend.
- **HS256 with one secret**: only the backend signs and verifies. An EdDSA key pair would only help if another service verified tokens.
- **Argon2id at 19 MiB, 2 passes, 1 lane**: the OWASP first choice, about 30 to 60 ms a hash, small enough for a container, with rate limits stopping memory exhaustion by many sign ins.
- **7 days idle and 30 days at most, no remember me box**: a stolen cookie cannot live for ever and customers are not forced to sign in daily.
- **Reuse revokes only that session**: a session is already the token family, and revoking every session would let one stale cookie sign a customer out everywhere.
- **Cookies `pp_access` and `pp_refresh`** over `__Host-` names: the `__Host-` prefix fails on plain http in Safari, which would break the local demo, and there are no sibling subdomains to defend against.
- **Per route rate limits now, lockout in row 12**: a GA sign in should not run wide open for days, and the lockout columns belong to the recovery row.
- **409 `EMAIL_TAKEN`** over a silent success: the silent version needs a verification email, which row 12 builds.

Decisions I made for you (the RECOMMEND items), each with the pick, the reason and the runner up:
- **Forms use server actions** (`useActionState` with a `<form action>`), not route handlers. They work without JavaScript, Next already checks the origin on them, and the existing actions folder is built for this. Runner up: route handlers called from `fetch`, which would need a manual origin check.
- **Sign out takes the refresh token in the body**, not the bearer. It still works when the access token has expired, and revoking is safe to repeat. Runner up: bearer based sign out, which fails after the 15 minutes.
- **A new `@AllowAnonymous()` marker** beside `@Public()`. `@Public()` skips the service key too, and the auth routes must still need it. Runner up: reusing `@Public()` and checking the key inside each route, which is easy to forget.
- **Refresh is limited per client IP (60 a minute), not per session.** I offered per session earlier, but the session is not known before the token is checked, and keying on the token hash would reset on every rotation.
- **Password is normalised to NFKC before hashing** so the same typed password matches across devices and keyboards. Runner up: no normalisation, simpler but surprising for accented passwords.
- **Access token claims are `sub`, `sid`, `iat`, `exp` only.** Role and status are read from the database each request, so a stale claim can never grant anything.
- **The "too many attempts" message has no countdown.** `call()` does not expose response headers, and widening it for one sentence is not worth a change to the shared client.
- **Rate limit counts stay in memory.** One Compose container is the deployment, and a shared store is a Follow up.
- **Error codes**: `EMAIL_TAKEN` (409), `INVALID_CREDENTIALS` (401), `ACCOUNT_SUSPENDED` (403), `INVALID_REFRESH_TOKEN` (401), plus the existing `UNAUTHORIZED` for any bad access token. One refresh code covers unknown, expired, revoked and reused, so the answer leaks nothing.
- **The logout answer is 200 with `result: null`** (the standard envelope from spec 0003) rather than 204, so callers handle one shape.
- **The `/me` call is shared per request with React `cache`** and sits inside `Suspense` to satisfy Cache Components and the root layout rule.

Changes made after an independent cross check (a read only pass on a different model, 2026-12-05), each accepted by the engineer as one batch:
- **One trusted context middleware** instead of reading forwarded headers in guards. The rate limiter and the request id run before any guard, so trust has to be decided first. Runner up: a guard ordered earlier, which still leaves the request id set too soon.
- **Express `trust proxy` stays off.** With a hop count set, `req.ip` believes `x-forwarded-for` from any caller. We read the header by hand, only when trusted, and only when it holds one valid IP.
- **Rightmost `x-forwarded-for` entry from Next.** The first entry is chosen by the browser, so one person could dodge every IP limit by changing it.
- **Named throttlers with a marker**, and `write` skipped on the auth routes, because the global `write` budget (30 a minute on every POST) would have capped refresh below the 60 a minute the spec promises.
- **A four step refresh** (read, status check, conditional rotate, previous hash path) instead of one joined `UPDATE`, so a suspended user gets 403 and not a misleading 401, and every time value comes from `Clock`.
- **Expiry values are seconds counted on the backend** (`accessTokenExpiresIn`, `refreshTokenExpiresIn`), so clock skew between Next and the backend cannot change a cookie's life.
- **A `userMenu` slot on the shells** instead of a synchronous `user` prop, because the user comes from an async call that must sit in `Suspense`.
- **Placeholder landing pages and `PROTECTED_PREFIXES`**, because the route groups hold only layouts and every redirect after sign in would otherwise 404.
- **Proxy does the cookie checks, `Suspense` children do the role checks.** The token carries no role, so only a page that can call `/me` can choose the landing page.
- **Sign in and register revoke an existing session first**, so an old session does not stay live when someone signs in as another user.

## Update 2026-12-05: decisions after the fresh model review

The build was verified, tested and then read by a second model (`opus`, reviewing code that `sonnet` wrote). Two of its findings were not code slips but wrong or missing decisions in this spec, and three more asked for rules the spec only half stated. The engineer chose to settle all five here. Review findings that are plain code or doc fixes are listed in the spec's Follow up and are not decided here.

### Decision A: where the address for the rate limits comes from

**What was wrong.** AC-13 and AC-14 trust one address from Next, and the Value sourcing row said Next forwards the rightmost entry of `x-forwarded-for`, "with no proxy in front the header is left out". That last sentence is false. The installed Next (`base-server.js`, line 620, `req.headers['x-forwarded-for'] ??= socket.remoteAddress`) only fills the header when it is missing and keeps whatever a browser sent. In the documented `docker run -p 3000:3000` setup a browser can write the rightmost entry itself, so each request can get a fresh bucket for `register`, `loginIp` and `refresh`, and only the per email limit is left.

**Options considered.**
- *Trusted hop count, set on purpose (chosen).* Next takes the Nth entry from the right, where N is how many proxies in front of it add to the header. 0 means believe nothing. Production refuses to start without a stated value. Pro: one number states the trust, it is the standard practice, and a wrong setup fails loudly at start. Con: one more setting, and the deployment must really run behind that many proxies.
- *Always trust the rightmost and document the proxy.* Pro: no code change. Con: a deployment that forgets the proxy is silently open, and this is the exact mistake the review caught in our own docs.
- *Drop per address limits as the main defence.* Pro: nothing to trust. Con: password spraying across many emails is then limited only by a site wide budget, and a site wide budget lets one person lock out everyone.

**Why.** The failure to avoid is silent: a limit that looks on and does nothing. A setting that has to be stated, and that stops production from starting when it is not, turns that silent mistake into a loud one at deploy time. With 0 the backend sees only Next's own address, so every customer shares one bucket. That is wrong for production and acceptable for a demo, which is exactly why production insists on a stated value. A browser can still write the header when Next is reached directly with a value above 0, so the spec says that setup is unsupported and the README repeats it.

**The /64 rule (settled by expertise, not asked).** A single customer network normally owns a whole /64 of IPv6 addresses, so keying a limit on the full address gives an attacker a new bucket per address. Every limit therefore keys on the /64 prefix, and an IPv4 mapped IPv6 address counts as its IPv4 address. The audit row and the session keep the full address.

### Decision B: what a repeated refresh gets inside Next

**What was wrong.** The security model says anyone presenting the previous refresh token within the 10 second window gets an access token and never a new refresh token (AC-9). The Next side kept the winner's whole answer for that window and handed it to every repeat, new refresh token included. Someone holding a stolen old cookie who reached Next inside the window would have received a fresh seven day refresh token, where the backend alone would have given a 15 minute access token.

**Options considered.**
- *Repeats get an access token only (chosen).* Only the request that started the refresh gets the new refresh token and so sets the new cookie. Every other request is answered from the kept result with the refresh token removed. Pro: the Next side now matches the backend and the security model, and the backend is still spared repeated calls and the per address refresh budget. Con: if the winner's response never reaches the browser, the browser keeps the old refresh token, and once the grace window passes the reuse rule revokes that session, so the user signs in again.
- *Keep handing out the full answer and change the spec.* Pro: most forgiving for real users. Con: it widens the stolen cookie window the security model was written to narrow.
- *Remove the Next cache.* Pro: simplest. Con: a page with many prefetches makes many refresh calls, and with one shared address that spends the 60 per minute refresh budget quickly.

**Why.** A stolen refresh cookie is the attack refresh rotation exists to blunt. A rare lost response costing a user a revoked session and a new sign in is a smaller harm than a copyable seven day token, and the spec already accepts that reuse detection reaches back only one rotation.

### Decision C: three review findings that the spec wording itself got wrong

- **A time limit on backend calls (5 seconds).** The spec had no number, so the build had none, and a backend that accepts connections and then never answers would block every page for about five minutes, with the retry screen of AC-18 never appearing. A call that gives up counts as the existing synthetic `NETWORK_ERROR`, so the unavailable branch and the cleanup of the kept entry both happen. Chosen over a longer limit because a person waits on these calls to see a page. The number is a constant, not a setting, to keep the surface small.
- **`getCurrentUser` has three answers, not two.** The frontend API table said "401 gives null", and AC-18 said a 5xx keeps the session, but the build returned null for every failure, so a backend blip or a 429 would sign people out of the UI. Only a 401 or a missing cookie means signed out.
- **The check belongs in the page, not the layout.** AC-19 said "a protected layout" redirects. The Next documentation installed here warns that layouts are not run again on a soft navigation and do not stop the page below from running, so a revoked session could keep using a page. `requireUser()` is called in each protected page (and later in the data layer where data is read), a scan test fails when a page forgets it, and the layouts keep only the user menu. Chosen over keeping the gate in the layout "for first loads" because a check that holds only sometimes teaches the next rows to rely on it.

### Cross check of this update (2026-12-05, `opus` reading a spec that `sonnet` wrote)

The cross check found 12 places where the builder would still have had to invent a rule. All were closed in the spec at the engineer's choice (apply the recommended fixes):
- **A failed refresh must not look like a sign out.** The `x-auth-unavailable` request header (set by `proxy.ts`, deleted when a browser sends it) is now part of AC-18, and `getCurrentUser` answers unavailable when it is set, before it reads the cookies.
- **`/auth/me` answers are fully classified**: 200 is the user, 401 or no cookie is signed out, anything else is unavailable and logged.
- **`/`, `/sign-in` and `/register`** redirect only on a user answer, and render as normal otherwise.
- **The `Suspense` boundary stays in the layouts** (a bare boundary, no check), because `requireUser()` reads request data and Cache Components needs one above it.
- **Without `x-pathname`** `requireUser()` redirects to plain `/sign-in`.
- **The scan test finds protected pages from their URL**, so a new route group needs no list edit.
- **The kept refresh result has stated mechanics**: the caller that creates the entry is the starter, repeats get `refreshToken: null` worked out from the stored result, the timer starts when the call settles, 401 and 403 are kept for the window and transient failures are deleted at once.
- **The 5 second limit covers the whole call** (connect, headers, body), server actions and the older `apiFetch` included.
- **The failures the limit can cause are written down as accepted limits** (a refresh finishing after Next gave up, a `register` committed but timed out, a lost first response).
- **The production check for `TRUSTED_PROXY_HOPS` runs at server start** in `instrumentation.ts`, because `next.config.ts` runs only at build time, and the value is parsed strictly in every environment.
- **`rateLimitKey(ip)` has an exact rule** (zone stripped, IPv4 as is, IPv4 mapped to IPv4, other IPv6 to its first four groups plus `::/64`), also applied to the `req.ip` fallback.

## References

**Project sources** (verifiable, in this repo):
- `AGENTS.md` (backend and frontend): stack, guard and `@Public()` rules, throttling, check first party packages first
- Spec 0001, rules 4, 5, 6 and 13 and its Follow up list of items left to this spec
- Spec 0002, the `users`, `customers`, `roles` and `sessions` models and the retention notes
- Spec 0003, the error code registry, the response envelope, the request id follow up and the bearer scheme note
- Spec 0004, the `AuthShell`, the route groups and the downstream notes for row 6
- `.claude/skills/nestjs-production/` (per user rate limits, guard order, in memory counts, trust proxy)
- `node_modules/next/dist/server/base-server.js`, line 620 (Next fills `x-forwarded-for` only when it is missing), and `node_modules/next/dist/docs/app/guides/authentication.md` (layouts and soft navigation)
- `docs/reviews/2026-12-05-feat-email-password-sign-in.md` in both repos (the fresh model review that raised these decisions)

**Practices and standards**:
- OWASP Password Storage Cheat Sheet (Argon2id minimum cost of 19 MiB, 2 passes, 1 lane)
- NIST SP 800-63B password guidance (length over composition rules, a maximum length cap)
- OAuth 2.0 security best current practice (refresh token rotation with reuse detection)
- OWASP session management guidance (HttpOnly, Secure and SameSite cookies, server side revoke)
- Constant time work for unknown users (a dummy hash check) to avoid account enumeration by timing
- Trusted proxy hop counting: believe the Nth address from the right of `x-forwarded-for`, never the left side that a client writes
- IPv6 /64 as the unit of one customer network when limiting by address

**Links** (web verified on 2026-12-05):
- NestJS, Authentication (`@nestjs/authentication`; refresh tokens, family revoke, store interfaces, scrypt default): https://docs.nestjs.com/security/authentication.md
- npm registry entry for `@nestjs/authentication` (1.0.0 published 2026-12-04, needs `@nestjs/core ^12`): https://registry.npmjs.org/@nestjs/authentication
- npm registry entry for `@nestjs/jwt` (12.0.5): https://registry.npmjs.org/@nestjs/jwt
- npm registry entry for `@node-rs/argon2` (2.2.2): https://registry.npmjs.org/@node-rs/argon2
- `@node-rs/argon2` README: https://github.com/napi-rs/node-rs/tree/main/packages/argon2
