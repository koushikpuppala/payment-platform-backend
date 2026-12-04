# 0001. Payment platform stack and architecture

**Date**: 2026-12-03
**Status**: Accepted

## Summary

We build two small apps from your own templates: a NestJS API (the backend) and a Next.js site (the frontend), kept in two repos. The backend is one deployable program that owns payments, sign in, permissions and gateway choice. The Next.js server sits in front of it, so the browser only ever talks to Next and secret tokens stay in server only cookies. We keep what the templates already give us and add only a few well known pieces (official gateway SDKs, a job queue, Mailpit and AWS SES for email). Where a new package is still early (version 0.x), we write the small piece ourselves. The rules below also pin down the places where the templates would quietly break a payment system, such as a shared rate limit, money in JSON, and webhook storage.

## Decision

**Chosen option**: Option 1: Template stack as a modular monolith, Next.js server as the gateway, own small reliability services.

Build both repos on the template stacks. Keep one backend process (modules, not services). The browser never calls the backend. The Next.js server calls it, holds the session cookies, and forwards the user's access token. Payment safety (idempotency, outbox, webhook verification, timeouts) is written as small owned code inside the backend. Gateway SDKs live only inside the three gateway adapters.

**Implementation skills**: `stripe-best-practices` (`stripe/ai`, `.claude/skills/stripe-best-practices/`) · `prisma-client-api`, `prisma-cli`, `prisma-upgrade-v7` (`prisma/skills`, `.claude/skills/<name>/`) · `amazon-ses` (`aws/agent-toolkit-for-aws`, `.claude/skills/amazon-ses/`)

### Architecture decisions (the rules the build must honor)

**Shape and boundaries**

1. **Two repos, one contract.** `payment-platform-backend` and `payment-platform-frontend`, both private on GitHub, default branch `master`, pull requests with Conventional Commit titles. The backend serves the OpenAPI document that is the contract. The frontend commits an `openapi.json` snapshot with generated types, and CI fails when the snapshot drifts from the backend's document. A contract change lands as a backend and frontend pull request pair. Tooling is decided in the API contract spec.
2. **Modular monolith.** One backend process. Feature modules under `src/modules`: `auth`, `users`, `rbac`, `branches`, `invoices`, `payments`, `gateways` (adapters and routing), `webhooks`, `reconciliation`, `refunds`, `outbox`, `auditLog` (the template's existing module name), `email`, `health`. No microservices and no separate worker deployable. Queue processors run inside the same process. The template's `notes` module and sample seed are removed.
3. **Gateway SDK containment.** `stripe`, `razorpay` and `cashfree-pg` are imported only inside `src/modules/gateways/adapters/<provider>/`. The common gateway interface and its types live in `src/types`. A Biome restricted import rule fails lint if any other folder imports an SDK.

**Browser, session and identity**

4. **Next.js server is the only client of the backend.** The browser talks to Next only. Server actions and route handlers call the backend with `apiFetch`, and Next stores the access and refresh tokens in HttpOnly, Secure cookies with `SameSite=Lax` (Strict would drop the session on the redirect back from a gateway). Route handlers that change data check the `Origin` header. Backend CORS stays as the template has it, because no browser calls it. The Swagger page is served by the backend itself (same origin), and its route needs a relaxed Content Security Policy, because the template's policy (`default-src 'none'`) blocks the page.
5. **Token refresh happens in `proxy.ts`.** Server components cannot set cookies, so Next refreshes before expiry in `proxy.ts` (Next 16's replacement for middleware): it reads the token's expiry, refreshes, and sets the cookies on the response. One refresh in flight per session on the Next side, plus a short reuse grace window on the backend, so parallel requests do not trip refresh token reuse detection. `apiFetch` returns the HTTP status, so callers can tell 401, 409 and 422 apart.
6. **Identity forwarding.** The template's `x-api-key` stays as the Next to backend service credential, and the user's `Authorization: Bearer` token travels with it. Next also forwards the real client IP (`x-forwarded-for`), the user agent (`x-client-user-agent`) and a request id (`x-request-id`, accepted only if it matches `^[A-Za-z0-9_-]{8,64}$`). The backend trusts these only when the service key is valid, and `TRUST_PROXY` is set to the number of hops. Signed in routes are rate limited per user id, not per IP, so all users do not share the Next server's bucket. Queue jobs carry the request id in their data. Provider webhooks are the only public routes without the key.

**Webhooks**

7. **Webhook routes.** Controllers use `@Public()` and `@SkipThrottle()` (the signature is the guard, and a tunnel puts all providers on one IP), take no `@Body()` DTO (the global pipe rejects unknown fields), read `req.rawBody`, have a fixed path per provider under `/api/v1/webhooks/`, and a `WEBHOOK_BODY_LIMIT` of 1mb. The response wrapper is fine, providers ignore the body.
8. **Verification inside adapters.** Each adapter exposes one `verifyWebhook` method that calls its official SDK check (Stripe `constructEvent`, Razorpay `validateWebhookSignature`, Cashfree `PGVerifyWebhookSignature`) on the raw bytes. The app is created with Nest's `rawBody` option. Never re serialise parsed JSON for a signature check. `@nestjs/webhooks` is not used.
9. **Store, dedupe, process, reply.** Events are stored with a unique `(provider, dedupe_key)` and a `processed_at`. Dedupe keys: Stripe `event.id`, Razorpay the `x-razorpay-event-id` header, Cashfree a SHA 256 of the raw body (it sends no event id). Early on, store and process in one transaction. Once the outbox exists, store the event plus an outbox row in one transaction. Reply 2xx only after commit, so a failed processing step is retried by the provider and never lost to the dedupe check.

**Money and data**

10. **Money.** Whole minor units (paise, cents) in a Postgres `bigint` column (Prisma `BigInt`), always with a `currency` code, limited to an allow list (INR and USD) so the minor unit exponent is always known. Services hold amounts as `bigint`. The API sends and receives plain integers through an explicit `toMoney()` mapper at the controller edge, with a range check against `Number.MAX_SAFE_INTEGER`. Inside JSON columns (outbox payloads), queue job data, logs and audit rows, money is a decimal string, and a BigInt safe replacer goes into the audit `toJson` and `redact` helpers. Never patch `BigInt.prototype`. Cashfree takes decimal major units, so its adapter converts minor to major as a string and parses webhook amounts back the same way. No floating point arithmetic on money anywhere.
11. **Transaction pattern.** Services always open their own `db.$transaction` (the template audit helper skips it when audit is off). A new audit call writes one or many audit rows inside the caller's transaction, and the template rule that all audit writes go through `recordChange` is amended to allow it. Isolation stays ReadCommitted, and the invoice row is locked with `SELECT ... FOR UPDATE` before any allocation, because "no allocation beyond the amount due" is a sum across rows and cannot be a CHECK constraint. No network, Redis or email call runs inside a transaction (Prisma's interactive timeout is 5 seconds). Side effects run after commit or through the outbox.
12. **Idempotency by database key.** Payment creation takes an `Idempotency-Key` header. The checkout page creates a UUID when it renders and posts it as a hidden field, and Next passes it through (a key made inside the action would let a double click create two payments). A unique constraint on `(customer, key)` plus a hash of the request body, written in the transaction that creates the payment. A partial unique index allows only one unfinished payment per invoice. On a unique violation, re read and return the existing payment. Same key with a different body returns 422, a request while the first is still in flight returns 409, and keys are kept 24 hours. `@nestjs/idempotency` is not used.
13. **Time.** `TZ=UTC`, `timestamptz(3)` columns on every new model (the template's `Note` uses plain timestamps), and an injectable `Clock` for expiry, staleness and delayed webhook tests.
14. **Money reads are never cached.** Payment, attempt and invoice balance reads skip `CacheService`, so polling never sees a stale status.

**Background work and provider calls**

15. **Outbox owned in Prisma.** An `OutboxEvent` model in the normal schema. Business writes insert an outbox row in the same transaction. A relay job claims unsent rows with `FOR UPDATE SKIP LOCKED` and enqueues them with `jobId = outbox id`, and marks a row sent only when its job completes (a sweep re drives unprocessed rows). Consumers are idempotent. `@nestjs/outbox` is not used, because it keeps its own tables outside Prisma migrations.
16. **Queue and schedules.** BullMQ through `@nestjs/bullmq`. It builds its own Redis connection from `Configuration` with unlimited retries per request (the template client gives up after one) and a `bull:` key prefix. Compose Redis runs with append only persistence and no eviction. Recurring work (outbox relay, stale attempt reconciliation) uses BullMQ job schedulers, so it runs once with several instances. A `QUEUE_WORKERS_ENABLED` flag is off in e2e tests. `@nestjs/schedule` is not added.
17. **Provider calls.** One small helper gives every gateway call a hard timeout (`GATEWAY_TIMEOUT_MS`). Every create sends our attempt id as the provider side key (Stripe `Idempotency-Key`, Razorpay `receipt`, Cashfree `order_id`), so reconciliation can find a create that timed out. Creates are still never retried automatically: a timed out create stays `pending` and is settled by reconciliation or the provider's webhook. Safe reads may retry.
18. **Gateway credentials live in environment variables only.** The database stores enabled flags, weights and display data, never keys, and no API response contains a credential. A gateway with missing keys counts as disabled for routing.

**Quality, delivery and operations**

19. **Tests.** Vitest and Supertest stay (unit specs beside the code, API tests in `test/` on real PostgreSQL and Redis). API tests run on a separate `app_test` database, with a truncate helper that re seeds roles and permissions, because the template tests delete rows from the database they run against. Provider calls are replaced by fake adapters swapped in through dependency injection. Webhook tests post payloads signed with the real signing algorithm and a test secret, so the real SDK verify code runs. No test calls a real gateway. Frontend keeps Vitest and Testing Library.
20. **Live sandbox checks are manual, not CI.** Stripe CLI forwards Stripe events to localhost. A cloudflared quick tunnel gives Razorpay and Cashfree a temporary public URL.
21. **Email.** One `EmailService` on `nodemailer`. Docker Compose starts Mailpit (SMTP 1025, inbox 8025) and the app sends there by default. Pointing the SMTP variables at the AWS SES SMTP endpoint (with a verified sender) sends real mail. Tests assert on a fake sender.
22. **First admin.** New seed work, shipped as compiled code (`node dist/seed.js`, because `tsx` is not in the production image) that is idempotent (upserts) and safe to rerun. It creates roles, permissions, demo data and the admin user from `ADMIN_EMAIL` and `ADMIN_PASSWORD`. In production it refuses to run with a weak or missing password and never prints it.
23. **Payment status in the UI.** The processing screen polls a GET route handler every few seconds and stops on a final status (server actions are POSTs queued one at a time, and would block other actions on the page). The redirect back from a gateway is never treated as proof of payment. No client data library is added.
24. **Docker.** Backend Compose runs PostgreSQL, Redis and Mailpit, and can run the app too. The frontend repo has its own Dockerfile and a Compose file that reaches the backend at `host.docker.internal` through `BACKEND_URL`. Running both is two documented commands, with no third repo.
25. **Observability.** Keep the template's Winston logging, request ids, audit log and optional Sentry. Add structured log lines for every payment state change and webhook outcome, and gateway health rows shown to admins. No metrics stack.

## Proposed stack

| Layer | Choice | Reason |
|---|---|---|
| Language | TypeScript 6 on the backend (Nest CLI does not support 7 yet), TypeScript 7 on the frontend | Both are what the templates already ship and pass CI with |
| Backend framework | NestJS 12 on Express, ESM, modular monolith | Template stack, one deployable, fastest to build in two days |
| Frontend framework | Next.js 16.5 App Router with Cache Components, React 19, Tailwind 4, zod 4 | Template stack, server only backend calls fit the gateway design |
| Primary database | PostgreSQL 17 | Template stack, transactions and constraints are the core of payment safety |
| ORM | Prisma 7, split schema files, uuid v7 ids | Template stack, migration history in one place |
| Cache and queue store | Redis 7 through `ioredis`, with persistence on in Compose | Already in the template, BullMQ needs it and must not lose jobs |
| Queue | `bullmq` 6 with `@nestjs/bullmq` 12 | Your brief names it, job schedulers cover recurring work |
| Password hashing | `@node-rs/argon2` (Argon2id) | Prebuilt binaries, no compile step in the Alpine image |
| Session | Next.js server holds HttpOnly cookies and refreshes in `proxy.ts`, backend issues short access tokens and rotating refresh tokens (details in the sign in spec) | Refresh tokens never reach browser JavaScript |
| Payments | Official SDKs `stripe` 23, `razorpay` 2, `cashfree-pg` 6, only inside adapters | Carry signature checks and typed payloads, containment keeps core code SDK free |
| Idempotency | Own service on a unique database key | Package is version 0.0.4 with no Prisma store |
| Outbox | Own Prisma model plus a relay job | One migration history, matches your required entity |
| Money | Integer minor units in `bigint` plus currency (INR, USD) | Exact, matches how Stripe and Razorpay take amounts. Cashfree takes decimal major units, so its adapter converts as strings, never floats |
| Email | `nodemailer` with Mailpit locally, AWS SES SMTP when configured | One code path, real inbox in demos |
| Tests | Vitest and Supertest (backend, separate test database), Vitest and Testing Library (frontend) | Already wired, Jest style API |
| Hosting | Docker Compose only, no hosted deployment | Matches the assignment deliverables and the two day budget |
| Observability | Winston, request ids, audit log, optional Sentry, payment event log lines, admin gateway health | Template stack plus what admins need |
| Package manager | pnpm 12, `savePrefix '~'`, one day release age rule | Template stack |
| CI | The templates' GitHub Actions, plus a format check, a type check that includes spec files, and the contract drift check | Closes gaps found in the templates |

### Configuration required

Backend (each added to `Configuration`, `.env.example` and the production safety check):
- `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`: Stripe credentials.
- `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`: Razorpay credentials.
- `CASHFREE_APP_ID`, `CASHFREE_SECRET_KEY`, `CASHFREE_ENV`: Cashfree credentials and sandbox or production.
- `GATEWAY_TIMEOUT_MS`, `WEBHOOK_BODY_LIMIT`, `QUEUE_WORKERS_ENABLED`: provider timeout, raw body limit, queue switch.
- `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM`: email (Mailpit locally, SES in a demo).
- `FRONTEND_URL`: gateway return links and email links.
- `ADMIN_EMAIL`, `ADMIN_PASSWORD`: first admin seed.
- `TZ=UTC`, plus a test `DATABASE_URL` for `app_test`.
- Token secrets and lifetimes are decided in the sign in spec.

Frontend: `BACKEND_URL` and `BACKEND_API_KEY` (already there, server only). Cookie settings are decided in the sign in spec.

## Consequences

**Positive**:
- Two days of work lands on payment logic, not on scaffolding or evaluating packages.
- One transaction boundary covers payment state, allocation, audit and outbox, which is what makes duplicate and delayed callbacks safe.
- The browser never holds a refresh token, and the backend needs no credentialed CORS or its own CSRF scheme.
- The SDK containment rule keeps a fourth gateway a one folder change.
- Known template traps (shared rate limit, BigInt in JSON, the audit helper skipping its transaction, the test that wipes tables) are closed before any feature builds on them.

**Negative / tradeoffs**:
- We write and test idempotency, outbox and timeout code ourselves instead of using first party packages. That is more code, in exchange for no dependency on 0.x packages in the money path.
- The Next.js server becomes a required hop, with real work in it (`proxy.ts` refresh, forwarded identity, status polling route).
- The backend now trusts forwarded headers from the Next server, so the service key becomes a high value secret.
- Queue processors share a process with the API, so a stuck job can compete with requests for CPU. Fine at assignment scale, worth splitting later.
- The Razorpay and Cashfree sandboxes cannot be exercised in CI.
- Amending the template audit rule means the template's own guidance must be edited in this repo's `AGENTS.md`.

**Neutral**:
- The template's API key guard becomes the service key check, and real user authentication is added next to it in the sign in feature.
- The CORS change listed in scope row 4 is no longer needed.

## Follow-up

- [ ] Pass `{ rawBody: true }` where the app is created, in both `src/main.ts` and `test/app.ts` (neither does today), and add a test that a webhook route sees the exact bytes. Verify it works with the template's `useBodyParser('json', { limit })` in `configureApp`. If not, keep the raw bytes with the body parser's `verify` callback for the webhook routes only.
- [ ] Do a clean install of `@node-rs/argon2` on Node 26 Alpine (the Dockerfile image). Fall back to `argon2` if no binary matches.
- [ ] Amend `AGENTS.md` and `src/common/AGENTS.md`: the audit rule (new call that writes inside the caller's transaction), the money rules, the transaction rules, and that the template's request id, IP and rate limit behavior changes with forwarded identity.
- [ ] Update scope row 4 (API contract and conventions): drop the CORS change, add the `openapi.json` snapshot and drift check. Update scope row 1 to note the test database and compiled seed.
- [ ] Add a Biome restricted import rule for `stripe`, `razorpay` and `cashfree-pg` outside the adapter folders, during the tooling row.
- [ ] Add area `AGENTS.md` files for payments, webhooks, email and the gateway adapters once those folders exist, and a root pointer to each.
- [ ] Decide in the sign in spec: token secrets and lifetimes, cookie names, the refresh reuse grace window length, and the exact shape of the forwarded identity headers.
- [ ] Add the three conventions the installed skills will need in `AGENTS.md` once the skills are in place: Stripe (`src/modules/gateways/adapters/stripe/AGENTS.md`), Prisma (root), and SES (`src/modules/email/AGENTS.md`).
- [ ] Connect the optional MCP servers you picked (Stripe, Razorpay, Prisma) with `claude mcp add`, and confirm each endpoint on the vendor docs first. Record them in the `## Agent skills` section of `AGENTS.md`.
- [ ] Check Razorpay and Cashfree sandbox account limits before the Slice 3 rows.
- [ ] Consider the `@nestjs/outbox`, `@nestjs/idempotency` and `@nestjs/resilience` packages again once they reach version 1.0.

## Rationale

Reasoning and options: see [rationale.md](rationale.md).
