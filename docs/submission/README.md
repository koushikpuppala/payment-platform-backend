# Assignment submission

This is my answer to the practical system design and implementation assignment: a subscription and field service platform for an internet provider, with customers, plans, installation visits, payments, service activation, basic support and offline engineers. I designed the whole scenario (schema, API, diagrams) and built two workflows end to end with tests: Option A, payment handling, and Option B, installation completion. The code is in `payment-platform-backend` (NestJS API) and `payment-platform-frontend` (Next.js site). I chose the design decisions myself, and I used Claude Code as an assistant to help me build and document them (see AI tool usage).

## What is in this submission

| Deliverable | Where |
| --- | --- |
| Solution overview and assumptions | this file |
| Architecture diagram | [01-architecture](diagrams/01-architecture.png) |
| Workflow diagrams | [main workflow](diagrams/03-main-workflow.png), [service states](diagrams/04-service-states.png), [offline sync](diagrams/05-offline-sync.png), [payment callback](diagrams/06-payment-callback.png), [CI pipeline](diagrams/07-ci-pipeline.png) |
| ER diagram | [02-er-diagram](diagrams/02-er-diagram.png) |
| SQL schema | [schema-full-design.sql](db/schema-full-design.sql) (26 tables, the whole design) and the real [migrations](../../prisma/migrations) |
| Proof the schema refuses bad data | [schema-checks.sql](db/schema-checks.sql): 41 cases, each bad write refused and each good write allowed |
| API specification | [api-design.md](api-design.md) (the whole design) and [openapi.json](../../openapi.json) (the built routes) |
| Working implementation and tests | both repositories, see Tests below |
| Docker and CI outline | [deployment-and-ci.md](deployment-and-ci.md) |
| Risks, open questions, AI tool use | this file |

Every diagram is a Mermaid text file (`.mmd`, editable) with an exported `.png` and `.svg` beside it. To redraw one: `docker run --rm -v "$PWD:/data" minlag/mermaid-cli -i /data/diagrams/01-architecture.mmd -o /data/diagrams/01-architecture.png`.

## What I built

| Area | Status |
| --- | --- |
| Payment handling (Option A): hosted checkout, signed and duplicate safe callbacks, allocation to an invoice, reconcile, refunds, three gateways | Built and tested |
| Accounts, roles, permissions, branch scope, audit trail, idempotency, outbox worker, staff and admin screens | Built and tested |
| Installation completion (Option B): jobs, assign, edit and cancel with version checks, engineer completion that is safe to repeat and to send late, held submissions for office review, devices, materials, evidence references, staff screens with an offline safe form | Built and tested |
| Plans with price versions, services at several addresses, sold terms, activation rules and overrides | Designed (schema proven, API written, not coded) |
| Evidence file upload, the batch sync route, linking a completed job to service activation, basic support tickets | Designed |

The system I built does not know about plans or sold service terms yet: an installation job points at the customer's existing service reference. Activation (payment verified and installation verified) is the one rule that needs both halves, so I left it as a design.

## Assumptions

These are the assumptions I made where the brief did not say.

- About 100,000 customers, 150,000 services, 500 engineers and several thousand daily users. Peak is the start of the working day and the first week of the month: 50 requests a second, 5 payment callbacks a second and 2,000 installation completions a day. One PostgreSQL primary with a read replica is enough.
- One currency per invoice (INR or USD). Money is a `bigint` in minor units next to a currency code, never a float. Everything is stored in UTC.
- Roles are customer, staff and admin. Staff belong to one or more branches and an engineer is a staff user of the branch. A customer belongs to the branch that sold the service.
- Engineers use a phone browser and are offline for minutes to a day. Device clocks can be wrong, so the device time is kept for information and the server decides order.
- Customers pay on the provider's hosted page, so card data never reaches the system. The provider's callback, not the browser redirect, decides whether money arrived.
- I chose a modular monolith: one API with strict modules, one PostgreSQL database and an outbox table with a worker. One database gives real transactions across the rules that matter, and I can split the modules later because they talk through services and the outbox. The cost is that one bad release affects everything, so I keep releases small and migrations backward compatible.

## Architecture

![Architecture](diagrams/01-architecture.png)

- Clients: a web operations panel, a customer portal and a mobile friendly field app. The web server holds no business rules, and the browser talks only to it. The web server talks to the API.
- API: modules for auth, customers, plans, services, jobs, payments, support and audit. Controllers are thin, services hold the rules and open the transactions.
- Data: PostgreSQL is the only source of truth. Redis holds caches and rate limit counters and may fail open. Evidence files go to private object storage by signed URL, and only the key and a SHA 256 are stored.
- Background work: jobs are written to the outbox in the same transaction as the change, claimed with `FOR UPDATE SKIP LOCKED`, retried with backoff and parked as `dead` for a person to requeue.

The main workflow, from registration to activation, is in [03-main-workflow](diagrams/03-main-workflow.png). The office registers a customer and sells a plan. One transaction creates the service, copies the plan version's terms, creates an installation job and the first invoice. The customer pays, the verified callback sets the payment check, and the engineer's accepted completion sets the installation check. Each time either lands, activation runs in one transaction that re checks both, and the database refuses an `active` service that lacks them.

![Main workflow](diagrams/03-main-workflow.png)

## Edge cases handled

The six cases from the brief, and what I did for each:

- Several services or addresses per customer (designed): every service is one row with its own address, plan, terms and jobs, and a composite key stops it pointing at another customer's address.
- Duplicate or delayed callbacks and client retries (built): webhooks are verified on the exact bytes, stored under a unique `(gateway, provider event id)` and applied in one transaction. Writes that move money need an `Idempotency-Key`. One live payment per invoice is enforced by a partial unique index. A late success recovers a failed payment, a second success is kept as excess, and a wrong amount moves no money.
- Offline completion while the office changed the job (built): the job carries a `version` and the device sends the version it saw. A completion at the right version is accepted. A changed or already completed job keeps the submission and its evidence as `needs_review` (409) and an office user accepts or rejects it, audited. The same `clientSubmissionId` twice returns the first answer, and a device serial number can be installed at one place only.
- Activation only after installation and payment (designed): no route sets a status directly, `POST /services/{id}/activate` checks inside a transaction, an override needs a permission, a reason and a different approver, and a CHECK refuses an active row without both checks.
- Branch access (built for the payment and job sides): every query is scoped by the caller's branches and a row outside the scope answers 404, so the response does not confirm the id exists. Composite keys pin each row to its customer's branch, and a global guard refuses a route with no stated protection.
- Price or benefit changes (designed): plan versions are immutable, a service stores a copy of the terms it was sold with, and only an approved, audited terms change alters what it pays.

The offline sync and payment callback flows are drawn in [05-offline-sync](diagrams/05-offline-sync.png) and [06-payment-callback](diagrams/06-payment-callback.png).

## Transaction decisions

I use a transaction wherever more than one row must change together: sell a service, apply a payment callback, accept a job submission, activate a service, approve an override. I lock rows in one fixed order (invoice, payment, allocation, attempt, refund, and service before job), make no network call while a transaction is open, and write the audit rows in the same transaction as the change. Database constraints are the backstop for every money and state rule, so a bug in a service shows up as a database error. The detail is in [../guides/architecture.md](../guides/architecture.md#transaction-and-locking-decisions).

## Data model

![ER diagram](diagrams/02-er-diagram.png)

The main tables are users, roles, permissions and branches (access), customers and service addresses (who and where), plans, plan versions, services, service terms and activation overrides (what was sold), installation jobs, job submissions, materials and evidence (field work), invoices, payments, payment events and allocations (money), support tickets, and audit logs, idempotency keys and outbox events. Lists are indexed by `(branch_id, created_at DESC, id DESC)`, an engineer's day by `(engineer_id, status, scheduled_for)`, and the small hot sets (pending outbox rows, jobs needing review) by partial indexes.

## API

The full design, with examples, validation, status codes and pagination, is in [api-design.md](api-design.md). Built routes are in [openapi.json](../../openapi.json) and at `/api/docs` outside production. Every body and query is validated at the edge, lists cap `limit` at 100, and every error has one shape with a stable `code` and a request id.

## Tests

`pnpm test` runs the unit tests, `pnpm test:e2e` runs the API tests against a real PostgreSQL and Redis, and the frontend has its own `pnpm test`.

| Required area | Where |
| --- | --- |
| Normal flow | `test/payments.e2e-spec.ts`, `test/installationJobs.e2e-spec.ts` |
| Validation failures | `test/payments.e2e-spec.ts`, `test/contract.e2e-spec.ts`, `test/installationJobs.e2e-spec.ts` |
| Duplicate requests | `test/payments.e2e-spec.ts`, `test/webhooks.e2e-spec.ts`, `test/installationJobs.e2e-spec.ts` (same submission twice, twice at once) |
| Permission checks | `test/permissions.e2e-spec.ts`, `test/invoices.e2e-spec.ts`, `test/installationJobs.e2e-spec.ts` (another branch answers 404) |
| Failure and edge cases | `test/retry.e2e-spec.ts`, `test/reconcile.e2e-spec.ts`, `test/refunds.e2e-spec.ts`, `test/paymentMatrix.e2e-spec.ts`, `test/installationSchema.e2e-spec.ts` |

A database level test recomputes every stored counter after each money test, so a wrong total cannot hide. The payment scenarios across all three providers are in [../testing/payment-scenario-matrix.md](../testing/payment-scenario-matrix.md).

## Risks

| Risk | Why it matters | How to watch it |
| --- | --- | --- |
| Callback bursts and a backed up outbox | A billing run or a provider retry storm makes confirmations late, so customers pay twice or call support, and dead jobs hide failed refunds | Alert on the 5xx rate and p95 latency of `POST /webhooks/*`, on the age of the oldest pending outbox row and on any `dead` row (the admin dashboard shows both). Trace by request id. Move the worker to its own process first |
| Slow lists and table growth at 100,000 customers | Several thousand people use the lists daily and a 40 million row audit table makes every unindexed query slow | Enable `pg_stat_statements` and alert above 500 ms, watch table and index size. Lists already use an index backed sort with a tiebreak. Next: keyset paging, monthly `audit_logs` partitions, a read replica |
| Offline sync storms and evidence uploads | Many engineers come online together after an outage and mobile uploads drop half way | Track `needs_review` count and age, upload failure rate and database pool wait. Uploads go straight to object storage, and retries reuse the same `clientSubmissionId`, so they have no side effects |
| A provider's real field names differ from the written adapters | Razorpay and Cashfree were written from documentation and tested with fakes | Run each provider's sandbox before real use |

## Monitoring

- Winston logs with secrets redacted and a request id on every line, one audit file, optional Sentry.
- `GET /api/health` for liveness and `/api/health/ready` for the database and Redis, used by the Docker health check and any load balancer.
- The admin dashboard shows payments by status, gateway health, recent failures and dead jobs. Dead jobs and a `down` gateway are the two things to watch.
- The audit trail records sign in, sign out, lock and password events and every payment, refund, gateway and job change.

## Trade offs

The choices I made, and what each one costs:

- A Postgres outbox with a polling worker instead of a queue service: one source of truth and no extra service, at the cost of a few seconds of delay.
- Hosted provider pages instead of embedded forms: card data never touches the system, at the cost of leaving the site to pay.
- An engineer is a staff user of the branch, with no separate role yet: sign in and the admin screens stay unchanged, at the cost of office and field staff sharing one permission set.
- A held offline completion is kept and reviewed by a person instead of being merged by a rule: nothing is lost or applied wrongly, at the cost of office work after a conflict.

## Open questions and the interim approach

Where a requirement was unclear or a business decision could not safely be assumed, I did not guess in silence. I wrote the question and the interim approach I used.

| Question | Interim approach |
| --- | --- |
| What is the payment check before activation: the first invoice, a deposit, any payment? | The plan version holds `activation_payment_rule`. The default is `first_invoice_paid` |
| An office user cancels a job the engineer already installed offline. What happens to the customer, the devices and the bill? | Never apply it silently and never delete it. The submission is held as `needs_review` with its evidence and an office user decides, audited |
| Do existing customers ever move to a new price, and with what notice? | Never. A change needs an approved, audited terms change with an effective date |
| Who may override activation, and is a second approval needed? | A dedicated permission, a reason, a list of what is waived, and a requester and approver who differ |
| Does moving a service to a new address need a new installation? | Yes by default: a new job, and the service stays active until the office decides otherwise |
| Can a customer move to another branch, and who owns their history? | Admin only and audited. Rows keep the branch they were created with |
| Can a device clock be trusted? | No. The device time is stored for information, and the server's receive time and the job version decide order |
| What happens to an active service when a payment is refunded or charged back? | Nothing automatic. An office user decides on suspension |
| What is the retention period for audit rows and evidence? | Keep everything for now. Monthly partitions allow archiving later |

## Known limitations and what is left

- I have not run Razorpay and Cashfree against real sandboxes, or Stripe against the real API. All provider calls are faked in my tests, so each provider's sandbox must be run before real money moves.
- I did not build evidence upload (no storage service), the batch sync route, a separate engineer role, creating and assigning jobs from the screens, or the plan, service and support modules.
- I have not run every manual verify step in each spec's `verify.md` myself.
- Next on my list: an in system override request step, row level security as a second scope layer, keyset paging, `audit_logs` partitions and a scheduled refund status check.
- The worker still runs in the API process, and I have not added metrics and tracing yet.

## AI tool usage

I made the design decisions myself, one choice at a time, and wrote them down as specifications before any code: the stack, the gateway flow and routing, the outbox, the refund kinds, branch scope, the offline sync rules and the schema rules. I used Claude Code (Anthropic's Claude models) as an assistant to help me turn those specifications into code, tests and documents. A second Claude model reviewed my specifications and the code, including a full review of the branch, and I fixed or answered each finding in writing. The linters, type checks, builds and tests ran in my environment, and I applied the schema in this folder to a real PostgreSQL and exercised it with `schema-checks.sql`. I used no real payment credentials and moved no real money. I rendered the diagrams with the Mermaid CLI. I am responsible for this submission and can explain and defend every part of it. Anything marked designed or not run above is something I have not proved by running it.
