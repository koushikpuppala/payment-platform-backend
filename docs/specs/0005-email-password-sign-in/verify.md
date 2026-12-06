# Verify: Email and password sign in · spec 0005 · updated 2026-12-05
_Steps derived from spec 0005 acceptance criteria. `/check verify` runs these; `/test` locks the durable ones._

Setup: `docker compose up -d --wait`, `pnpm db:migrate:deploy && pnpm db:seed` (backend), then `pnpm start:dev` (backend) and `pnpm dev` (frontend, port 3000). In a browser, open a fresh foreground tab for each page (a background tab never finishes React streaming).

## UI / manual
- [x] Open `/register`, register `Asha` with a 12 character password → lands on `/invoices` with "Asha" and "Customer" in the top bar → AC-1, AC-17, AC-21
- [x] In devtools, `document.cookie` is empty; Application tab shows `pp_access` and `pp_refresh` HttpOnly, SameSite Lax (Secure only on https) → AC-17
- [x] Register the same email again with other letter case → one alert "An account with this email already exists…", name and email kept, password empty of any echo → AC-2, AC-20
- [x] Register with an 11 character password, and with 6 emoji → message under the password field; 12 emoji is accepted → AC-1, AC-20
- [x] Press the eye button on the password field → text shows, `aria-pressed` flips, button label stays "Show password" → AC-20
- [x] Sign out from the top bar → back on `/sign-in`, both cookies gone → AC-21
- [x] Open `/admin/gateways?x=1` signed out → `/sign-in?next=%2Fadmin%2Fgateways%3Fx%3D1` → AC-19
- [x] Sign in with a wrong password, and with an unknown email → the same alert "The email or password is not right." → AC-4, AC-20
- [x] Sign in at `/sign-in?next=//evil.test`, then at `/sign-in?next=/invoices/9` → first lands on `/invoices`, second on `/invoices/9` → AC-19
- [x] Delete only `pp_access` in devtools and reload `/invoices` → page renders signed in, new `pp_access` (Max-Age 900) and a rotated `pp_refresh` → AC-18
- [x] Revoke the session in the database (`update sessions set revoked_at=now()`), reload `/invoices` → ends on `/sign-in?next=%2Finvoices` with the form, no redirect loop → AC-19
- [x] Stop the backend, delete `pp_access`, reload `/invoices` → "We cannot check your session right now" with Try again, cookies kept; start the backend, Try again → page → AC-18
- [x] Suspend the user (`status='suspended'`), delete `pp_access`, reload → `/sign-in?reason=suspended` with the suspended notice, cookies cleared → AC-18
- [x] Sign in as a staff user and as an admin (create them with the test helper or SQL) → land on `/staff/payments` and `/admin`; a signed in visitor opening `/`, `/sign-in`, `/register` is sent to their page → AC-3, AC-19
- [x] Turn JavaScript off, submit `/sign-in` and `/register` with bad and good values → messages and redirects still work → AC-20
- [x] Keyboard only: tab through each form, submit with Enter, reach the show button → AC-20
- [x] Axe in the browser on `/sign-in` and `/register` (light and dark) → zero violations → AC-20

## Commands
- [x] `pnpm test && pnpm test:e2e` in the backend → all pass → AC-1 to AC-16
- [x] `pnpm check && pnpm typecheck && pnpm build` in both repos → clean (backend `vitest.config.ts` formatting is a separate, earlier edit) → all
- [x] `pnpm openapi:generate && git diff --exit-code openapi.json` (backend), then `pnpm api:sync && pnpm api:generate && git diff --exit-code openapi.json src/types/openapi.generated.ts` (frontend) → no drift → AC-12
- [x] `pnpm test` in the frontend → all pass → AC-17 to AC-22
- [x] Start the backend in production mode with `JWT_ACCESS_SECRET` unset, then 31 bytes long → refuses to start both times → AC-16
- [x] `curl -X POST :8080/api/v1/auth/login` with no `x-api-key` → 401 → AC-7
- [x] `curl` register with `"role":"admin"` in the body → 400 `VALIDATION_FAILED`, no user created → AC-1
- [x] 6 registers from one `x-forwarded-for` with the service key → the 6th is 429 with `Retry-After`; without the key, a forged header does not change the bucket → AC-13, AC-14
- [x] `GET /api/v1/audit-logs` as customer, staff, admin, and with no bearer → 403, 403, 200, 401 → AC-12
- [x] Sign in, sign out, then call `/auth/me` with the old access token → 401 at once → AC-10, AC-7
- [x] Send one refresh token twice at once, then again after 11 seconds → one rotates, the second gets `refreshToken: null`, the late replay revokes only that session → AC-8, AC-9
- [x] Grep the backend logs from a full run for the email, password, a token and a hash → none found → AC-5, AC-15

## Value sourcing (one step per row of the spec table)
- [x] `users.role_id` → register creates a `customer`, never another role (try the body `role`) → AC-1
- [x] `sessions.expires_at` → 7 idle days after each refresh, never past created plus 30 days (move the clock in `test/session.e2e-spec.ts`) → AC-8
- [x] `sessions.ip_address` and `user_agent` → send `x-forwarded-for` and `x-client-user-agent` with and without the key → AC-14
- [x] `accessTokenExpiresIn`, `refreshTokenExpiresIn` → whole seconds from the backend; cookie Max-Age equals them even when the Next clock is moved by an hour → AC-17
- [x] Guard role and status → change `users.role_id` or `status` while a token is live → the next request reflects it → AC-7
- [x] Rate limit tracker → client IP from `req.context`, email from the trimmed lowercase body → AC-13
- [x] `next` target and landing page → the role map and the `next` rules, with hostile values → AC-19
- [x] Forwarded headers (Next) → rightmost `x-forwarded-for`, fresh request id, browser user agent → AC-14

## Acceptance-criteria coverage
- AC-1, AC-2 · register steps, race test `auth.e2e-spec.ts` · AC-3, AC-4 · sign in steps · AC-5 · leak scan `authLeaks.e2e-spec.ts` · AC-6 · `token.service.spec.ts` · AC-7 · guard tests · AC-8, AC-9, AC-10 · `session.e2e-spec.ts` · AC-11 · `me` · AC-12 · audit role, contract test · AC-13 · `rateLimit.e2e-spec.ts` · AC-14 · middleware spec, forwarded headers · AC-15 · leak scan · AC-16 · `configuration.spec.ts`, production start step · AC-17 to AC-22 · `proxy.test.ts`, form, action and layout tests, browser steps.

## Review changes (spec update 2026-12-05, milestone 5)
- [ ] Send 11 failed logins from 11 different addresses inside one IPv6 /64 (with the service key and `x-forwarded-for: 2001:db8:1:2::N`) → the 11th is 429 `RATE_LIMITED` with `Retry-After`, and an address in another /64 still gets 401 → AC-13
- [ ] Send logins from `203.0.113.9` and from `::ffff:203.0.113.9` → they count in one bucket, and the 11th is 429 → AC-13
- [x] Start the frontend with `TRUSTED_PROXY_HOPS=1` and call `/invoices` with `x-forwarded-for: 6.6.6.6, 198.51.100.7` and a `pp_refresh` cookie → the backend sees `198.51.100.7`; with `0` it sees no address; with `2` it sees `6.6.6.6` → AC-14
- [x] Run `pnpm build && pnpm start` with `NODE_ENV=production`, once with `TRUSTED_PROXY_HOPS` unset and once set to `abc` → both print "Refusing to start" and exit 1; `0` starts; `pnpm build` itself is never blocked → AC-23
- [x] Point `BACKEND_URL` at a server that accepts and never answers, delete `pp_access`, reload `/invoices` → the retry state ("You are still signed in") appears in about 5 seconds, no cookie is cleared → AC-18, AC-21
- [x] Open the same signed in page in two tabs with an expired `pp_access` and reload both at once → one backend refresh call; only the first response sets a new `pp_refresh`, the second sets `pp_access` only, and both pages render signed in → AC-18
- [ ] Signed out, move to `/invoices` by a link inside the app (a soft navigation) → lands on `/sign-in?next=%2Finvoices`; then stop the backend with a valid session → the page shows the retry state and the visitor is not signed out → AC-19, AC-21
- [x] Take `await requireUser()` out of one protected `page.tsx` and run `pnpm test` → `src/test/protectedPages.test.ts` fails and names the page → AC-19
