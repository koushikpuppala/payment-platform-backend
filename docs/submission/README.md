# Subscription and field service platform: solution design and submission

This is the written answer to the "Practical System Design & Implementation Assignment". It designs the whole scenario (customers, plans, installation visits, payments, service activation, basic support, offline engineers) and it builds two workflows end to end: **Option A, payment handling**, and **Option B, installation completion** (jobs, office changes, the engineer's offline completion, conflict handling).

Read this file first. It points to everything else.

## 1. What is in this submission

| Deliverable | Where |
| --- | --- |
| Solution overview and assumptions | this file (sections 2, 3 and 11) |
| Architecture diagram | [diagrams/01-architecture.png](diagrams/01-architecture.png), editable source [01-architecture.mmd](diagrams/01-architecture.mmd), also [svg](diagrams/01-architecture.svg) |
| Workflow diagrams | [03 main workflow](diagrams/03-main-workflow.png), [04 service states](diagrams/04-service-states.png), [05 offline sync](diagrams/05-offline-sync.png), [06 payment callback](diagrams/06-payment-callback.png), [07 CI pipeline](diagrams/07-ci-pipeline.png) (each has a `.mmd` source and an `.svg`) |
| ER diagram | [diagrams/02-er-diagram.png](diagrams/02-er-diagram.png), editable source [02-er-diagram.mmd](diagrams/02-er-diagram.mmd) |
| SQL schema | [db/schema-full-design.sql](db/schema-full-design.sql) (26 tables, the whole design) and the real migrations in [prisma/migrations](../../prisma/migrations) (the built part) |
| Proof the schema enforces the rules | [db/schema-checks.sql](db/schema-checks.sql): 41 cases, each bad write refused and each good write allowed |
| API specification | [api-design.md](api-design.md) (the whole design, with examples) and [openapi.json](../../openapi.json) (the built routes, generated from the code) |
| Working implementation and tests | this repository ([payment-platform-backend](https://github.com/koushikpuppala/payment-platform-backend)) and its UI, [payment-platform-frontend](https://github.com/koushikpuppala/payment-platform-frontend) |
| Deployment setup and CI outline | [deployment-and-ci.md](deployment-and-ci.md), plus the real [Dockerfile](../../Dockerfile), [docker-compose.yml](../../docker-compose.yml) and [.github/workflows](../../.github/workflows) |
| Technical notes (assumptions, trade offs, limits) | this file, plus [../guides/assignment-report.md](../guides/assignment-report.md) and [../guides/quality-review-and-handover.md](../guides/quality-review-and-handover.md) |
| Use of AI tools | section 13 |

The diagrams are Mermaid text files (editable) with exported PNG and SVG images. To redraw one: `docker run --rm -v "$PWD:/data" minlag/mermaid-cli -i /data/diagrams/01-architecture.mmd -o /data/diagrams/01-architecture.png`.

## 2. What is built and what is designed

The assignment asks for a full design and one working workflow. I built **Option A** first because money is where a wrong rule costs the most, and because the callback, retry and allocation rules in the brief (duplicates, delays, timeouts) can be proved with tests.

| Part | Status |
| --- | --- |
| Payment handling: create payment, hosted checkout, signed and duplicate safe callbacks, allocation to an invoice, reconcile, refunds, three gateways | **Built and tested** |
| Users, roles, permissions, branch scope, sessions, audit trail, idempotency, outbox worker, admin and staff screens | **Built and tested** |
| Plans with price versions, services at several addresses, sold terms, activation rules and overrides | **Designed** (schema proven in `schema-checks.sql`, API in `api-design.md`, not coded) |
| Installation jobs: create, assign, edit, cancel with version checks, engineer completion that is safe to repeat and to send late, held submissions for office review, devices and materials, evidence references, branch scope, audit | **Built and tested** (Option B, `test/installationJobs.e2e-spec.ts`, `test/installationSchema.e2e-spec.ts`) |
| Evidence file upload (signed URLs and private storage), the batch sync route, linking a completed job to service activation | **Designed** (no storage service is wired, and the service and plan modules are not coded) |
| Basic support tickets | **Designed** |

The built system is a payment platform for invoices plus installation jobs. It does not yet know about plans or sold service terms: a job points at the customer's existing service reference. Where the scenario links activation to a payment and a verified installation (a service becomes active when the first invoice is paid and the installation is verified) the design is complete and the building blocks it relies on (verified callbacks, allocation, branch scope, idempotency, audit) are the ones that are built. Section 5 marks each rule as built or designed.

## 3. Assumptions

**Scale.** About 100,000 customers, 150,000 services (some customers have several), several thousand daily users, 500 engineers. Peak load is the start of the working day and the first week of the month (invoices): I assume 50 requests a second at peak, 5 payment callbacks a second during a billing burst, and 2,000 installation completions a day. A single PostgreSQL primary with a read replica handles this with room to spare. Row counts a year in: about 3 million invoices and payments, 40 million audit rows, 2 million evidence files.

**Money.** One currency per invoice (INR or USD). Money is a `bigint` in minor units (paise, cents) next to a currency code, never a float.

**People.** Roles are `customer`, `office` (staff), `engineer`, `branch_manager` and `admin`. Office users, engineers and branch managers belong to one or more branches. A customer belongs to exactly one branch (the branch that sold the service). Branch changes are an admin action.

**Devices.** Engineers use a phone browser (a PWA). They are offline for minutes to a day. Device clocks can be wrong.

**Payments.** Customers pay through a hosted provider page, so card data never reaches the system. The provider's callback, not the browser redirect, decides whether money arrived.

**Time.** Everything is stored in UTC.

**Architecture choice: a modular monolith.** One deployable API with strict modules (auth, customers, plans, services, jobs, payments, support, audit), one PostgreSQL database, and an outbox table with a worker for background work. Why not microservices: at this scale one database gives us real transactions across the rules that matter (activation touches the service, the job, the invoice and the audit log together), a team can run it without a platform group, and the modules can be split out later because they talk through services and the outbox, not through each other's tables. The worker runs inside the API process today and is a separate process when load asks for it. The honest cost: one deploy unit means one bad release affects everything, so releases are small and migrations are backward compatible.

## 4. Architecture and the main workflow

![Architecture](diagrams/01-architecture.png)

- **Clients.** A web operations panel (office and admin), a customer portal, and a mobile friendly field app that keeps a local queue. The web servers hold no business rules and no secrets the browser could read: the browser talks to the web server, the web server talks to the API.
- **API modules.** Each module owns its tables and exposes services to the others. Controllers are thin (parse, authorise, call a service). Services contain the rules and open the transactions.
- **Data.** PostgreSQL is the only source of truth. Redis holds caches and rate limit counters and is allowed to fail open. Evidence files (photos, signatures) go to private object storage by signed URL, and only the key and a SHA 256 are in the database.
- **Background work.** The outbox table holds jobs written in the same transaction as the change that needs them (send mail, reconcile a payment, retry a refund). A worker claims rows with `FOR UPDATE SKIP LOCKED`, retries with backoff, and parks a failing job as `dead` for a person to requeue.
- **External.** Payment providers (calls out, signed webhooks in), mail and SMS, logs and metrics.

### The main workflow, registration to activation

![Main workflow](diagrams/03-main-workflow.png)

1. An office user registers the customer and adds one or more service addresses. Both rows carry the user's branch.
2. The office user sells a plan for an address. In **one transaction** the system creates the service in `pending_installation`, copies the plan version's price and benefits into the service's own terms, creates an installation job and creates the first invoice.
3. The job is assigned to an engineer. The customer pays the invoice on the provider's hosted page.
4. The provider's signed callback is verified, de duplicated and applied in one transaction: the payment is marked paid, the money is allocated to the invoice, and `payment_verified_at` is set on the service.
5. The engineer completes the job (online or later, from the offline queue). An accepted submission sets `installation_verified_at`.
6. Each time either check lands, the system tries to activate. Activation runs in one transaction that locks the service row, re checks both conditions (or an approved override) and sets `active`. The database also refuses an `active` row that lacks them, so a bug in the code cannot activate a service by accident.

![Service states](diagrams/04-service-states.png)

### Design choices

- **Authentication.** Email and password (Argon2id), a short lived access token (15 minutes), a rotating refresh token (7 days idle, 30 days cap) with reuse detection, email verification, password reset, an account lock after repeated failures, and "sign out of all devices". Tokens live in HttpOnly cookies set by the web server, never in browser storage. Built: see [../guides/auth-and-rbac.md](../guides/auth-and-rbac.md).
- **Authorization.** Two checks on every request. A permission (`jobs.complete`, `services.override_activation`) says what the role may do. Row scope says which rows: a customer sees their own, branch staff see their branches, admin sees all. The permission and the scope are read from the database on each request, so removing access takes effect at once.
- **Validation.** Every body and query is validated at the edge by a typed schema (type, length, range, enum, allowed sort fields, a hard maximum page size of 100). The service layer re checks the business rules that need data (the plan version is current, the address belongs to this customer).
- **Error handling.** One error shape for the whole API: `{ error: true, code, message, errors?, requestId }`. The `code` is stable and clients switch on it. A request id is on every response and every log line. Unknown failures answer 500 with no internals. A provider timeout answers 502 or 504 and leaves a clean record.
- **Transactions.** Required wherever more than one row must change together: sell a service (service, terms, job, invoice, audit), apply a payment callback (event, payment, allocation, invoice, service check, audit), accept a job submission (submission, job, service check, audit), activate a service, approve an override. The rules for them: lock rows in one fixed order (invoice, payment, allocation, attempt, refund, and service before job in the full design), never make a network call while a transaction is open, and store the audit rows in the same transaction as the change.

## 5. The six edge cases

For each case: the rule, how the API prevents the wrong action, how the database prevents it, and whether it is built.

### 5.1 A customer with several services or addresses

**Rule.** A service points to exactly one address and carries its own plan, terms, status and jobs. Changing a service changes only that service.
**API.** Every service route is `/services/{id}` and loads one row by id, scoped to the caller's branch. "Move this service to another address" is a `PATCH` of that service's `addressId`. Editing the text of an address changes the physical place for every service at it, on purpose, and the response lists the affected services.
**Database.** `services.address_id` is a foreign key to one address. A composite key `(address_id, customer_id)` makes it impossible to point a service at another customer's address. There is no table that holds "the customer's service": there is one row per service.
**Proof.** `schema-checks.sql` cases 1 to 3. **Status:** designed.

### 5.2 Duplicate or delayed callbacks, and client retries after a timeout

**Rule.** A callback is applied at most once. A client that repeats a request after a timeout gets the first answer, not a second action.
**API.** Webhooks are public but signed: the signature is checked on the exact bytes received, and a bad or missing signature answers 400 and stores nothing. Client writes that move money (create payment, create refund) require an `Idempotency-Key` header. The same key and the same body returns the stored result. The same key with a different body is refused (422). Two requests with the same key at once: the second answers 409 until the first finishes.
**Database.** `payment_events` has a unique key on `(gateway, provider_event_id)` (a hash of the signed body where the provider has no event id), so a repeat is a unique violation that becomes "already applied". The event is stored and applied in one transaction, so a crash in between replays safely. `allocations` is unique on `(payment, invoice)`. `payments` has a partial unique index that allows one pending payment per invoice, so two requests with different keys still produce one payment. A late success after expiry recovers a failed payment. A second success for a paid payment is recorded as excess for a person to refund, not allocated twice. Amount and currency from the provider must match the attempt or the event is stored as `failed` with no money moved.
**Proof.** Built and tested: [../testing/payment-scenario-matrix.md](../testing/payment-scenario-matrix.md) (every scenario across Stripe, Razorpay and Cashfree) and the API tests `test/payments.e2e-spec.ts`, `test/webhooks.e2e-spec.ts`, `test/retry.e2e-spec.ts`. **Status:** built.

![Payment callback](diagrams/06-payment-callback.png)

### 5.3 An engineer completes an installation offline, and the office changed the job meanwhile

**Rule.** A completion is never applied silently on top of a changed job, and never lost. The server decides, using the job's version.
**How the device works.** When it loads a job, the app remembers the job's `version`. When the engineer completes it offline, the app creates a `client_submission_id` (a UUID, made once, reused on every retry), stores the submission with the `base_version` in a local queue, and uploads evidence by signed URL when there is a signal. Then it posts the submission.
**API.** `POST /installation-jobs/{id}/submissions` carries `clientSubmissionId`, `baseVersion`, the device time (informational only), devices, materials and evidence keys. The server locks the job row and decides:

| Situation | Result |
| --- | --- |
| This `clientSubmissionId` was seen before | `200` with the stored answer. Nothing changes. |
| Job is open and `baseVersion` equals the current version | `201`, submission accepted, job completed, service check run |
| Job was cancelled, reassigned or edited (version moved on) | `409 JOB_CHANGED`, the submission and its evidence are **kept** as `needs_review` with the reason, the job is untouched |
| Job already completed by another accepted submission | `409 JOB_ALREADY_COMPLETED`, kept as `needs_review` |

An office user then accepts or rejects the held submission (`POST .../submissions/{id}/resolve`), and that decision is audited.
**Database.** `job_submissions.client_submission_id` is unique, so the same upload twice cannot create two rows. A partial unique index allows one `accepted` submission per job. `installation_jobs.version` is bumped by every office change. A partial unique index allows one open job per service. A device serial number is unique, so the same device cannot be recorded as installed in two places.
**Proof.** `test/installationJobs.e2e-spec.ts` (every row of the table above, plus two identical submissions sent at once, two office changes with the same version, a reassigned engineer, a cancelled job and the resolve decision) and `test/installationSchema.e2e-spec.ts` (each database rule by constraint name). `schema-checks.sql` case 5 proves the same rules on the full design schema. **Status:** built (Option B). What differs from the design text is listed in [api-design.md](api-design.md#installation-jobs-built-option-b).

![Offline sync](diagrams/05-offline-sync.png)

### 5.4 A service must not become active until installation and payment are satisfied

**Rule.** `active` requires `installation_verified_at` and `payment_verified_at`, or an approved override. The plan version says whether installation is required and what counts as the payment check (`first_invoice_paid`, `deposit_paid` or `none`).
**API.** There is no route that sets a status directly. `POST /services/{id}/activate` runs the check inside a transaction that locks the service row, and answers `409 ACTIVATION_NOT_READY` with the list of missing checks. The system also tries to activate automatically each time a payment or an installation check lands. `POST /services/{id}/activation-override` needs the permission `services.override_activation`, a reason of at least 10 characters, a list of what is waived (`installation`, `payment`), and a **different** person as requester. It is audited.
**Database.** The check constraint `services_active_needs_checks` refuses any row that is `active`, `suspended` or `terminated` without both verifications or an override reference. `activation_overrides` is unique per service and refuses requester equal to approver. So even a bug or a manual SQL update cannot create an active service without the checks.
**Proof.** `schema-checks.sql` case 4. **Status:** designed. The payment verification it depends on (callback, allocation, paid invoice) is built.

### 5.5 Roles and branch access: changing an ID must not reveal another branch's records

**Rule.** The id in the URL is never trusted. Every read and write is scoped by the caller's branches, and a row outside the scope looks like it does not exist.
**API.** Every handler asks for a scope (customer, branch list, or all) and adds it to the query: `WHERE id = $1 AND branch_id = ANY($2)`. A row outside the scope answers `404`, not `403`, so the response does not even confirm that the id exists. Lists are scoped the same way, and filters like `branch=` are ignored for a non admin. Ids are UUIDs, not counters, so they cannot be walked, but the scope check is what protects the data, not the unguessable id. Permissions are checked by a global guard that fails closed: a route with no stated protection is refused, and a test scans every route to prove each states one.
**Database.** Every row that belongs to a branch carries `branch_id`, and composite foreign keys such as `(customer_id, branch_id)` make it impossible for a service, job, invoice or ticket to disagree with its customer's branch. As a second layer for a later release, PostgreSQL row level security can enforce the same scope from a session setting, so a forgotten `WHERE` still returns nothing.
**Proof.** Built and tested for invoices, payments, refunds and staff accounts: `test/permissions.e2e-spec.ts` and the scope tests in `test/invoices.e2e-spec.ts`, `test/paymentSearch.e2e-spec.ts`. `schema-checks.sql` cases 2 and 6 prove the branch pinning. **Status:** built for the payment side, designed for the rest.

### 5.6 Package prices or benefits change, existing subscriptions keep their terms

**Rule.** A plan is a list of immutable versions. A service stores a copy of the price, currency, billing period and benefits it was sold with. Only an explicit, approved change alters what an existing service pays.
**API.** New services are sold on a `planVersionId` that is currently valid, otherwise `422`. Publishing a new price creates a new plan version and closes the old one for new sales. `POST /services/{id}/terms-changes` records an explicit change: effective date, new price or benefits, a reason, and an approver who is not the requester.
**Database.** `plan_versions` rows cannot be changed once published (a trigger refuses any change except closing it with `valid_to`). `service_terms` is written once at purchase and a trigger refuses any update. `service_terms_changes` holds explicit changes, and the view `current_service_terms` returns the sold terms with the latest change that has started applied on top. Invoices copy the price at the moment they are issued, so an old invoice never changes.
**Proof.** `schema-checks.sql` case 3. **Status:** designed. The built invoices already store their own totals and never recompute from a price.

## 6. Data model, schema and the three "prevent" questions

![ER diagram](diagrams/02-er-diagram.png)

The full SQL is in [db/schema-full-design.sql](db/schema-full-design.sql). It runs on an empty PostgreSQL 14 or newer. The main entities: **users, roles, permissions, branches** (access), **customers, service_addresses** (who and where), **plans, plan_versions, services, service_terms, service_terms_changes, activation_overrides** (what was sold and on what terms), **installation_jobs, job_submissions, job_materials, job_evidence** (the field work), **invoices, payments, payment_events, allocations** (money), **support_tickets**, and the cross cutting **audit_logs, idempotency_keys, outbox_events**.

Indexes follow the queries: lists by `(branch_id, created_at DESC, id DESC)` so a page is an index scan and stays fast at 100,000 customers; `(engineer_id, status, scheduled_for)` for an engineer's day; partial indexes for the small hot sets (pending outbox rows, jobs needing review, one pending payment per invoice). The audit log is indexed by entity, branch and actor.

**How duplicate payment processing is prevented.** The signature is verified first. Then the event row is inserted with a unique key `(gateway, provider_event_id)`: a repeat violates it and is treated as already applied. The event and its effects commit together. Allocations are unique per payment and invoice, counters are guarded by `CHECK` constraints (allocated never above collected or total), and one pending payment per invoice is a unique partial index. Client retries use the `Idempotency-Key` table.

**How duplicate installation completion is prevented.** `client_submission_id` is unique, one accepted submission per job is a unique partial index, the job row is locked while the decision is made, and the job's `version` shows whether the office changed it.

**How unauthorized cross branch access is prevented.** Scope on every query, 404 for rows out of scope, composite foreign keys that pin the branch, a fail closed permission guard, and (later) row level security as a second layer.

## 7. API

The full design, with request and response examples, validation rules, status codes and pagination, is in [api-design.md](api-design.md). The routes that are built are in the generated [openapi.json](../../openapi.json) (also served at `/api/docs` outside production) and listed with their permissions in [../guides/routes-and-roles.md](../guides/routes-and-roles.md).

## 8. The implementation (Option A, payment handling)

**What it does.** A customer pays an invoice on a provider's hosted page. A provider callback (possibly repeated, late or out of order) is verified, de duplicated and applied: the payment status is recorded and the money is allocated to the invoice. Staff can search and review payments, an admin can reconcile with the provider, refund, and manage gateways.

**Where.** Backend (NestJS, Prisma, PostgreSQL, Redis): this repository. UI (Next.js): [payment-platform-frontend](https://github.com/koushikpuppala/payment-platform-frontend), with a customer invoice and pay flow, a payment status page that follows the verified callback, a staff payment search and review, and an admin dashboard.

**Run it locally** (needs Node, pnpm, Docker):

```bash
git clone https://github.com/koushikpuppala/payment-platform-backend && cd payment-platform-backend
pnpm install
cp .env.example .env                 # then set JWT_ACCESS_SECRET to 32 random bytes
docker compose up -d --wait          # PostgreSQL, Redis, Mailpit (mail inbox on http://localhost:8025)
pnpm db:generate && pnpm db:migrate:dev
SEED_DEMO_DATA=true SEED_DEMO_PASSWORD='ChangeMe-Demo-12' pnpm db:seed
pnpm start:dev                       # API on http://localhost:8080, docs on /api/docs
```

Demo users after the seed: `asha@example.test` (customer), `staff@example.test`, `admin@example.test`, all with the seed password. Payments need provider test keys in `.env` (`STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET`, optionally Razorpay and Cashfree). Without keys the API answers 503 for a payment and everything else works. For the web UI, follow the frontend README (`pnpm dev` on port 3000).

**Tests.** `pnpm test` (438 unit tests), `pnpm test:e2e` (517 API tests against a real PostgreSQL and Redis), and in the frontend `pnpm test` (1,410 tests). They cover the points the brief lists:

| Required test area | Where |
| --- | --- |
| Normal flow | `test/payments.e2e-spec.ts` (pay, callback, allocate, invoice paid) |
| Validation failures | `test/payments.e2e-spec.ts` (missing `Idempotency-Key`, same key with a different body), `test/contract.e2e-spec.ts` (bad bodies and query values answer the stable error shape) |
| Duplicate requests | `test/payments.e2e-spec.ts` (same key twice, two keys at once), `test/webhooks.e2e-spec.ts` (callback twice) |
| Permission checks | `test/permissions.e2e-spec.ts` (every route), `test/invoices.e2e-spec.ts` (another customer's invoice answers 404) |
| Failure and edge cases | `test/retry.e2e-spec.ts`, `test/reconcile.e2e-spec.ts`, `test/refunds.e2e-spec.ts`, `test/paymentMatrix.e2e-spec.ts` (provider timeout, success after expiry, wrong amount, second success kept as excess, lost callback recovered by reconcile) |

A database level test recomputes every stored counter from its source rows after each money test (`assertCountersConsistent`), so a wrong total cannot hide. The full scenario list is [../testing/payment-scenario-matrix.md](../testing/payment-scenario-matrix.md).

## 9. Quality, security and deployment

- **Authentication, roles, branch permissions.** Sections 4 and 5.5 and [../guides/auth-and-rbac.md](../guides/auth-and-rbac.md).
- **Sensitive data.** Passwords are Argon2id hashes. Tokens (refresh, reset, verify) are stored as hashes. Card data never touches the system (hosted pages). Provider keys live in environment variables, never in the database or an API response. Logs and audit rows redact password, token, key and email fields before they are written. Production start refuses a missing API key, a wide CORS origin, a short or sample JWT secret. Evidence files sit in private storage, served only by short lived signed URLs.
- **Audit history.** Every change to data writes an audit row in the **same transaction** (actor, action, entity, old and new values with sensitive fields redacted, request id). The table is append only. Sign in, sign out, lock, password and permission events are audited as well as every payment, refund, gateway and job change. The admin dashboard and the audit API read it.
- **Deployment.** A multi stage `Dockerfile` (non root user, tini, health check, migrations on start) and a Compose file with an `app` profile. See [deployment-and-ci.md](deployment-and-ci.md).
- **CI.** GitHub Actions on every pull request: lint, type check, build, unit tests, API tests on PostgreSQL and Redis, OpenAPI drift check, Docker build, dependency audit, secret scan, and a conventional commit title check. Outline and diagram in [deployment-and-ci.md](deployment-and-ci.md).

### Three performance and reliability risks, and how to watch them

| Risk | Why it matters here | How to monitor and investigate |
| --- | --- | --- |
| **1. Callback bursts and a backed up outbox.** A billing run or a provider retry storm sends many callbacks at once, and hot invoice rows queue behind each other. | Late confirmations make customers pay twice or call support. Dead jobs hide failed refunds or mail. | Alert on callback 5xx rate and on p95 latency of `POST /webhooks/*`. Alert on the age of the oldest pending outbox row and on any `dead` row (the admin dashboard shows both). Investigate by request id: the log line, the audit rows and the stored event show the whole path. The per address `write` rate limit must not apply to webhooks (it does not, and a test proves it). Scale the worker into its own process first. |
| **2. Slow lists and table growth at 100,000 customers.** Customer, service, invoice and audit lists grow without bound, and `OFFSET` paging slows down on deep pages. | The operations panel is the daily tool of several thousand users. A 40 million row audit table makes every unindexed query painful. | Enable `pg_stat_statements` and alert on queries above 500 ms. Watch table and index size and bloat. Lists already page by an index backed sort with an `id` tiebreak and cap `limit` at 100. Next steps: keyset paging for deep pages, monthly partitions for `audit_logs`, and a read replica for reports and search. |
| **3. Offline sync storms and evidence uploads.** Many engineers come online together after a network outage, each sending photos. A mobile connection drops uploads half way. | Slow or failed uploads block completions. A retry flood can overload the database connection pool. Conflicts pile up for the office. | Track the number of `needs_review` submissions and their age, upload failure rate, bytes per upload, and database pool wait time. Uploads go straight to object storage by signed URL, so they never hold an API connection. The app retries with backoff and the same `clientSubmissionId`, so retries are free of side effects. Investigate a stuck job from its submission rows and the audit trail. |

## 10. Assumptions I could not check (said plainly)

- Razorpay and Cashfree field names were written from their documentation and tested with fakes and correctly signed test payloads. They have **not** been run against each provider's sandbox. Stripe was not run against the live API either. All provider calls are faked in the tests. A person must run each provider's sandbox before real money moves.
- The manual verify steps written beside each specification (`docs/specs/*/verify.md`) were run by the engineer's tooling for the areas listed in [../guides/quality-review-and-handover.md](../guides/quality-review-and-handover.md), not all by a person.
- The full scenario (plans, services, installation, offline sync, support) is a design with a proven schema, not running code.

## 11. Open questions and the interim approach

The brief asks me to say when a requirement is unclear or a business decision cannot safely be assumed, and to propose an interim approach rather than guess in silence.

| # | Question | Why it cannot be assumed | Interim approach in this design |
| --- | --- | --- | --- |
| 1 | What exactly is the "payment check" before activation: the first invoice paid, a deposit, any payment, or a credit limit? | It changes revenue risk and customer experience, and may differ by plan. | The plan version holds `activation_payment_rule` (`first_invoice_paid`, `deposit_paid`, `none`). Default is `first_invoice_paid`. |
| 2 | An office user cancels a job, but the engineer already installed the equipment offline. What happens to the customer, the devices and the bill? | It is a commercial and a legal decision (equipment left on site, a customer who did not cancel). | Never apply it silently and never delete it. Hold the submission as `needs_review` with the evidence, and let an office user decide. The decision is audited. |
| 3 | Do existing customers ever move to a new price, and with how much notice? | Contract and consumer law differ by region. | Never. A service keeps its sold terms. A change needs an approved, audited `terms-changes` record with an effective date. |
| 4 | Who may override activation, for which checks, and is a second approval required? | It is a control against fraud. | A dedicated permission, a reason, a list of what is waived, and a requester and approver who are different people. The request step itself happens outside the system and the approver records who asked (a request workflow is a next step). |
| 5 | Does moving a service to a new address need a new installation? | Depends on the technology and the cost. | Yes by default: a new job, and the service stays `active` until the office decides otherwise. |
| 6 | Can a customer move to another branch, and who owns their history? | Branch revenue and access rules. | Admin only, audited, not built. Rows keep the branch they were created with, so history stays attributable. |
| 7 | Can a device clock be trusted? | Phones are often wrong. | No. The device time is stored for information. The server's receive time and the job version decide order. |
| 8 | What happens to an active service when a payment is refunded or charged back? | Policy. | Nothing automatic. The refund shows on the review screen and an office user decides on suspension. |
| 9 | What is the retention period for audit rows and evidence? | Legal. | Keep everything for now. The design allows monthly partitions so old months can be archived later. |
| 10 | The brief says choose Option A or B, but activation needs both a payment and an installation. | The two halves depend on each other. | Option A was built first, then Option B on the same building blocks (idempotency, version checks, audit). Activation itself stays designed, because the plan and service modules are not coded. |

## 12. Known limitations and what I would improve next

- Add evidence upload (signed URLs to private storage), the batch `POST /sync/submissions` route, a separate `engineer` role (today an engineer is a `staff` user of the branch), and the plan, service and support modules from the designed schema, so a completed job can feed service activation.
- Run Razorpay, Cashfree and Stripe against their sandboxes, then record a pass in each `verify.md`.
- An in system override request step, PostgreSQL row level security as a second scope layer, keyset paging, `audit_logs` partitions, and a scheduled refund status check.
- Move the worker to its own process and add metrics (Prometheus) and tracing (OpenTelemetry). Today there are structured logs with request ids, health and readiness routes, an admin dashboard and optional Sentry.
- Screens for branches, users and the audit log (the API exists).

## 13. Use of AI tools

I used **Claude Code** (Anthropic's Claude models) as a development aid throughout: to draft and refactor the code, write and run the tests, write documentation, and review changes. The engineer chose the stack and the design choice by choice (gateway flow, routing, outbox, refund kinds, branch scope, the schema rules above) in written specifications before code was written. A second, different Claude model reviewed specifications and the code (including a full review of the whole branch), and its findings were fixed or answered in writing. The tool ran the linters, type checks, builds and test suites in the engineer's environment, and the schema in this folder was applied to a real PostgreSQL and exercised by `schema-checks.sql`. No real payment credentials were used and no real money moved. The Mermaid diagrams were rendered with the Mermaid CLI. I am responsible for understanding and defending every part of this submission, and the sections above that say "designed" or "not run" are deliberate: they mark what has not been proved by running it.
