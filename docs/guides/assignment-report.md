# Assignment report

A payment handling platform in two repositories: `payment-platform-backend` (NestJS API) and `payment-platform-frontend` (Next.js site). Customers pay invoices through Stripe, Razorpay or Cashfree, the backend picks the gateway, and verified webhooks decide the payment status and the invoice allocation. Staff and admin monitor, reconcile and refund. Staff also complete installation jobs, including completions made offline and sent later.

## What was built

| Area | Delivered |
| --- | --- |
| Accounts | email and password sign in for three roles, rotating refresh tokens, email verification, password reset and change, sign out everywhere, account lock, admin suspend |
| Access | twelve permission keys, row scope by customer, branch or admin, staff accounts and branches created only by an admin |
| Invoices and payments | customer invoice list and detail, pay the full outstanding balance through a hosted page, idempotent create, status page that follows the verified webhook |
| Gateways | Stripe, Razorpay and Cashfree adapters behind one interface, weighted routing for INR, Stripe only for other currencies, gateway health, admin switches and weights |
| Money safety | signed webhooks on exact bytes, one transaction per event, dedupe, late and out of order events, amount checks, allocation caps, excess tracking, counters proved by a test |
| Operations | outbox and worker with retries and dead jobs, reconcile (manual and scheduled), retry with a reconcile first, refunds with credit notes, staff payment search and review, admin dashboard, audit trail |
| Installation completion | jobs created, assigned, edited and cancelled with a version check, an engineer completion that is safe to repeat and to send late, conflicts held for office review, devices and materials recorded, staff screens with a form that keeps the work on a poor connection |
| Delivery | Docker images and Compose for both repos, CI (lint, types, build, tests, OpenAPI check, Docker, audit, secret scan), a scenario matrix across all three providers |

## Assumptions

- One currency per invoice, INR or USD. Customers pay the full outstanding balance only (no partial payment).
- Razorpay and Cashfree take INR only. Everything else goes to Stripe, decided from the invoice's own currency, never from the browser.
- A customer's region is not collected. Routing uses currency, which is what the invoice already carries.
- The admin sets a staff member's first password (the API has no email invite). It is not forced to change on first sign in.
- Invoices are created by a seed script. There is no invoice creation API or screen.
- An engineer is a staff user of the branch. Device clocks can be wrong, so the job version decides order, not the device time.
- Provider field names for Razorpay and Cashfree were written from their documentation, with fakes in tests.

## Edge cases handled

- The same payment request twice, or two different keys at once: one live payment per invoice, enforced by the database.
- A provider that never answers: the call is cut at `GATEWAY_TIMEOUT_MS`, the attempt and payment fail on record, and a new key adds a new attempt.
- A crash between the provider's answer and the save: the next request finishes the attempt with the same provider key.
- A webhook delivered twice, late, out of order, with the wrong amount, for an unknown payment, or with a bad signature.
- A success after the page expired, a second success for a paid payment (kept as excess), and a retry on an attempt the provider already settled.
- Two refunds at once for the same money, a refund over the cap, a provider that refuses or is down.
- An installation completed offline after the office changed or cancelled the job: kept for review, never applied silently and never lost.
- The same completion sent twice, two completions for one job, and a device serial number already installed elsewhere.
- Two admins suspending each other, a locked account guessed in parallel, a reset link used twice.

## Transaction decisions

See [architecture.md](architecture.md#transaction-and-locking-decisions). In short: a fixed lock order, a three step create so no network call holds a lock, store and process a webhook in one transaction, database constraints as the backstop for every money rule, and an outbox for work after a commit.

## Risks

| Risk | Mitigation or note |
| --- | --- |
| A provider's real field names differ from the written adapters | each provider sits behind one adapter interface; fakes and signed test payloads cover the logic |
| A bug moves money wrongly | database CHECKs and triggers refuse impossible states; `assertCountersConsistent` runs in every money test |
| Mail is not retried | account mail is sent without waiting and a failure is logged; the user can ask again. Retrying would put a one time token in the outbox table in plain text, so it was left out |
| The worker runs in the API process | fine for one or a few instances (claims use `SKIP LOCKED`); move it to its own process if load grows |
| Webhook secret or keys missing | the adapter fails closed (every request invalid); production start refuses missing API key, wide CORS and a short JWT secret |
| Reconcile only helps attempts that reached the provider | an attempt left `created` has nothing to look up and is finished by the next payment request |

## Monitoring

- Logs (Winston, secrets redacted) with a request id on every line, one audit file, optional Sentry.
- `GET /api/health` (liveness) and `/api/health/ready` (database and Redis) for the Docker health check and any load balancer.
- The admin dashboard shows payments by status, gateway health, recent failures and dead jobs. Dead jobs and a `down` gateway are the two things to watch.
- The audit trail records sign in, sign out, password and lock events and every payment, attempt, refund and gateway change.

## Trade offs

- A Postgres outbox with a polling worker instead of BullMQ: one source of truth and no extra service, at the cost of a few seconds of delay.
- Hosted provider pages instead of embedded forms: card data never touches the system, at the cost of leaving the site to pay.
- Weights are random, so short runs differ from the weights.
- Staff and admin have no screens for password change or session list (the API exists).
- Excess money (a double payment) is detected and listed, then refunded by hand.
- A conflicting offline completion is decided by a person, not merged by a rule: nothing is applied wrongly, at the cost of office work.

## Known limitations and what is left

- No refund screen for customers, no automatic refund of excess, no partial payment.
- Pending refunds that the provider never confirms are completed only by the provider's event; there is no scheduled refund status check.
- Tests use fake provider adapters, with webhook payloads signed by the real algorithms.
- No invoice creation, no admin audit screen, no screens for branches and users (API only).
- Installation jobs are created and assigned through the API, with no screen yet. Photo and signature upload is not built.

## Quality review

I ran a full check of both repositories and had the money paths reviewed independently.

## AI tool usage

I decided the design choice by choice (stack, gateway flow, routing, outbox, refund kinds and so on) and wrote each decision down as a specification before any code. I used Claude Code (Anthropic's Claude models) as an assistant to turn those specifications into code, tests and documents in both repositories. A second model reviewed several specifications before I accepted them, and I applied the findings. All tests, type checks and builds ran in my environment and passed at each commit. The tool did not use real payment credentials or move real money.
