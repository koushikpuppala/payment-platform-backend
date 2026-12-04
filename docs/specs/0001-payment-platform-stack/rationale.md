# 0001. Payment platform stack and architecture: rationale

The build spec is [index.md](index.md). This file holds the reasoning and options, which a build does not need.

## Context

> ⚠️ Premise note: Two days is a small budget for auth, roles, three gateways, webhooks, a queue, an outbox, reconciliation, refunds and a frontend. A queue and an outbox before any measured load is a known failure pattern (premature optimisation). They stay in this design because your brief asks for background processing and durable event handling, but they are ordered late (Slice 4) and the first payment loop can run with synchronous webhook processing. If time runs out, drop rows from the bottom of the build order, not the safety checks (signature, dedupe, allocation limit).

This project is a payment handling platform for an assignment submission: customers pay invoices through Stripe, Razorpay or Cashfree, the backend picks the gateway, and verified webhooks decide payment status and invoice allocation. Staff and admins monitor, reconcile and refund. It is built by one engineer, in two private repos created from the engineer's own NestJS and Next.js templates, in two days.

**Compliance.** Payments are in play, so PCI DSS applies in principle. The design keeps card data off our servers: checkout uses each gateway's own hosted or embedded fields, and our code only sees provider references and statuses. Audit logging is not negotiable here, and secrets never reach logs or API responses.

**What the templates settle.** TypeScript, pnpm 12, Biome, NestJS 12 with Prisma 7, PostgreSQL 17, Redis, Winston logging with an audit log, rate limiting, Docker, CI, Next.js 16 with Tailwind 4 and zod. They do not settle sign in, roles, queues, raw webhook bodies, money, email, or how a browser session works when the frontend template only lets the server call the backend. The template backend also rejects `PUT` and unknown headers through CORS, and its response wrapper and audit log record only create, update and delete.

**Forces.** A hard two day deadline. Real sandbox accounts exist for all three gateways. Refresh tokens must never reach browser JavaScript. Money handling must be exact and every payment write must be safe to repeat. The frontend template forbids browser calls to the backend. NestJS has first party packages for idempotency, outbox, webhooks and resilience, but the research pass found them at versions 0.0.3 to 0.1.4.

## Options considered

### Option 1: Template stack as a modular monolith, Next.js server as the gateway, own small reliability services

Keep the template stacks. One backend process with feature modules. The Next.js server calls the backend and holds the cookies. Idempotency, outbox, timeouts and webhook verification are small owned pieces. Official gateway SDKs sit inside adapters.

**Pros**:
- Smallest number of new moving parts, and each is boring and well known.
- One transaction covers state, allocation, audit and outbox.
- Refresh tokens stay server side. No credentialed CORS or custom CSRF.

**Cons**:
- We write and test idempotency, outbox and timeout code ourselves.
- The Next.js server must handle token refresh, including parallel requests.

### Option 2: Same stack, but adopt the first party NestJS packages (idempotency, outbox, webhooks, resilience)

Use `@nestjs/idempotency` 0.0.4, `@nestjs/outbox` 0.1.4, `@nestjs/webhooks` 0.0.4 and `@nestjs/resilience` 0.0.3 for the reliability pieces.

**Pros**:
- Less code to write, and the patterns are documented by the framework authors.
- Future framework upgrades keep the pieces aligned.

**Cons**:
- All four are pre 1.0, and they sit on the money path.
- Idempotency ships no Prisma store, so the store is custom anyway.
- Outbox creates its own tables through its own migrate command, a second schema owner next to Prisma.
- Razorpay and Cashfree need custom signature schemes for the webhooks package, and resilience decorators make an accidental retry of a create call easy.

### Option 3: Browser calls the backend directly

The backend sets the session cookies and the browser calls it with credentialed CORS.

**Pros**:
- One less hop, and no token refresh logic in Next.js.

**Cons**:
- Needs credentialed CORS, cross site cookie settings and a CSRF scheme of our own.
- Breaks the template's rule that only the server talks to the backend, and widens what an XSS bug could reach.

### Option 4: Separate payment service and worker deployables

Split payments and background processing into their own services and processes.

**Pros**:
- Independent scaling and failure isolation of the money path.

**Cons**:
- Roughly three times the build and operations cost for no measured need, a known failure pattern (premature microservices).
- Cross service transactions would replace one database transaction, which is the heart of the safety story.

## Rationale

Option 1 fits the forces. The two day budget and one engineer rule out Options 4 and the extra operating cost it brings, and the template already runs everything a monolith needs. The strongest correctness requirement, safe repeats of every payment write, is easiest to prove when one database transaction covers payment state, allocation, audit and the outbox row, and Option 1 keeps that boundary.

Option 2 saves code but moves risk into the money path. Three of the four packages are below 0.1, idempotency needs a custom store, and outbox would split schema ownership, so the saved time is partly spent working around them. We take the same patterns without the packages, and re check them when they reach 1.0.

Option 3 is cheaper only on paper. Credentialed CORS, cross site cookies and a CSRF scheme are each a security task, and the template already points the other way. The Next.js server as gateway gives the same user experience with the refresh token out of browser reach. Its real cost is refresh handling for parallel requests, which is tracked as a follow up for the sign in spec.

**What the cross check changed.** An independent read of the first draft against the template code found the draft was not decision complete. The template's per IP rate limit and audit IP would have collapsed to the Next server's address, the audit helper drops its transaction when auditing is off, `BigInt` breaks JSON in five places, Next server components cannot set cookies, the template Redis client cannot serve BullMQ, and webhook storage and processing in separate transactions can lose an event the provider then retries. It also corrected three claims: the seed does not yet create an admin, Cashfree takes decimal major units, and the Swagger page needs its own security policy. Each is now a numbered rule in `index.md`. Two further changes came from the same read: sending our attempt id as the provider side key so a timed out create can be found by reconciliation (creates are still not retried), and polling a GET route handler instead of a server action, since actions are POSTs queued one at a time.

Smaller calls made inside Option 1: environment variables for gateway credentials (runner up: encrypted keys in the database, which needs key management we do not have time for), BullMQ repeatable jobs for schedules (runner up: `@nestjs/schedule`, which runs on every instance), signed fixtures plus fake adapters for tests (runner up: HTTP interception of the SDKs, which couples tests to SDK internals), and no metrics stack (runner up: a Prometheus endpoint, which the assignment does not need).

## References

**Project sources** (verifiable, in this repo):
- Backend template `AGENTS.md`: request flow, Prisma rules, the API key guard note, the first party package list.
- Frontend template `AGENTS.md` and `src/actions/AGENTS.md`: server only backend calls.
- `docs/scope/scope.md`, row 1 and the cut line.

**Practices & standards**:
- Idempotency keys for money operations.
- Transactional outbox.
- Never retry a non idempotent create automatically.
- Verify webhook signatures on raw bytes.
- Keep card data off your servers (PCI DSS scope reduction).
- Monolith first.

**Links** (web verified in the research pass on 2026-12-03):
- NestJS docs index: https://docs.nestjs.com/llms.txt
- NestJS idempotency: https://docs.nestjs.com/reliability/idempotency.md
- NestJS outbox: https://docs.nestjs.com/reliability/outbox.md
- NestJS webhooks: https://docs.nestjs.com/http/webhooks.md
- NestJS queues: https://docs.nestjs.com/application/queues.md
- NestJS resilience: https://docs.nestjs.com/reliability/resilience.md
- Stripe webhook endpoints: https://docs.stripe.com/events/manage-webhook-endpoints.md
- Cashfree webhook signature verification: https://www.cashfree.com/docs/payments/online/webhooks/signature-verification
- Mailpit releases: https://github.com/axllent/mailpit/releases/latest
- `@node-rs/argon2` source: https://github.com/napi-rs/node-rs
- `argon2` source: https://github.com/ranisalt/node-argon2

Facts cited without a link because the official page was not fetched: Razorpay webhook validation (`validateWebhookSignature`), the NestJS OpenAPI, authentication, authorization and scheduling pages, and the Mailpit Docker Hub page.
