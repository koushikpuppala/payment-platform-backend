# Scope: Payment Handling Platform (Option A)

A payment handling platform in two separate repositories, `payment-platform-backend` (from `nestjs-template`) and `payment-platform-frontend` (from `nextjs-template`). Customers pay invoices through Stripe, Razorpay or Cashfree, the backend picks the gateway, and verified webhooks decide the payment status and the invoice allocation. Staff and admins monitor, reconcile and refund. Built for a two day assignment submission.

**Build approach:** Tracer Bullet (prove one real invoice payment through every layer first, then thicken one segment at a time).
**Workflow:** Beta (after develop, `/check verify` then `/test`). Money and security rows carry `· GA` and also get a fresh model `/check review` and `/document`. `/architect` is the recommended first stop for a feature with a real decision, but skippable when you already know the build.

_These are recommendations to keep your build orderly, not requirements. Skip anything that does not fit: if you already know how to build a feature, use `/develop` and skip `/architect`. You decide when a feature is `done`._

**Two repositories.** Neither `payment-platform-backend` nor `payment-platform-frontend` exists yet. Each row says which repo it touches. Create both from the templates (with your approval) before the first scaffold, then copy this scope into each repo's `docs/scope/`.

**Cut line (two days).** Backend is complete. The frontend covers the core path only: auth, customer invoices and checkout, status and history, admin gateway configuration and routing, admin payment monitoring and reconcile, and a thin staff payment search. Everything else is under Deferred. Even with this cut it is tight: if time runs short, drop from the bottom of the build order upward (Slice 5 first, then Slice 4 refunds and reconciliation UI).

**Out of scope, not planned:** subscription plans and lifecycle, recurring billing, installation scheduling, engineer assignment, field app, offline sync, installation evidence, device tracking, service activation, ticketing.

## At a glance

| # | Feature | Phase | Status |
|---|---------|-------|--------|
| 1 | Stack, repos and architecture | Foundation | done |
| 2 | Coding standards and tooling | Foundation | done |
| 3 | Payment data model | Foundation | in-progress |
| 4 | API contract and conventions | Foundation | done |
| 5 | Design system and UI foundation | Foundation | done |
| 6 | Email and password sign in | Slice 1 | planned |
| 7 | Customer invoices | Slice 1 | planned |
| 8 | Pay an invoice through Stripe | Slice 1 | planned |
| 9 | Verified webhook to invoice allocation | Slice 1 | planned |
| 10 | Roles, permissions and ownership checks | Slice 2 | planned |
| 11 | Branches and staff provisioning | Slice 2 | planned |
| 12 | Account recovery and session security | Slice 2 | planned |
| 13 | Audit trail for security and payment events | Slice 2 | planned |
| 14 | Staff payment search and failure review | Slice 2 | planned |
| 15 | Razorpay gateway | Slice 3 | planned |
| 16 | Cashfree gateway | Slice 3 | planned |
| 17 | Gateway configuration and weighted routing | Slice 3 | planned |
| 18 | Background processing and outbox | Slice 4 | planned |
| 19 | Retry and multiple attempts | Slice 4 | planned |
| 20 | Reconciliation | Slice 4 | planned |
| 21 | Refunds | Slice 4 | planned |
| 22 | Admin payment monitoring | Slice 5 | planned |
| 23 | Payment scenario test matrix | Closing | planned |
| 24 | Docker and CI for both repos | Closing | planned |
| 25 | Documentation and assignment report | Closing | planned |
| 26 | Quality review and handover | Closing | planned |

## Foundations

### 1. Stack, repos and architecture · done
Create both repos from the templates and decide what the templates do not settle, so every slice builds on real structure. Open items: keep Vitest and Supertest (the templates use Vitest, your brief says Jest), how the browser session works with the server only frontend (the template never lets the browser call the backend), how raw webhook bodies are read, money representation, local email delivery, and the queue, outbox and idempotency approach. Backend and frontend.
**Done when:** the decisions are recorded in a spec, both repos exist, boot locally, pass build and health checks, and the frontend reaches the backend.
- [x] Decide the stack (spec): `/architect stack, repos and architecture`
- [x] Scaffold from the decision: `/develop stack, repos and architecture`
- [x] Verify it: `/check verify stack, repos and architecture`
- [ ] Test it: `/test stack, repos and architecture`
Spec [0001](../specs/0001-payment-platform-stack/index.md) · code in `./`

### 2. Coding standards and tooling · done
Capture conventions from the real scaffolded repos and adapt the template tooling: CI needs a format check and a type check that includes spec files, plus the new `AGENTS.md` rules for payments. Backend and frontend.
**Done when:** each repo's `AGENTS.md` reflects the real stack, and lint, format and type check run clean in CI.
- [x] Capture conventions and tooling choices: `/audit`, then `/develop tooling`

### 3. Payment data model · in-progress · GA
All the required entities with their constraints: users, roles, permissions, role permissions, branches, user branches, sessions, reset and verification tokens, customers, invoices, invoice items, service references, payments, payment attempts, payment events, allocations, refunds, gateway config, gateway health, outbox events and audit logs. Money in minor units. Backend.
**Done when:** migrations apply from scratch, unique and check constraints enforce one allocation per payment and invoice pair, event and idempotency uniqueness, and no allocation beyond the amount due, and a constraint test proves each.
- [x] Design it (spec): `/architect payment data model`
- [x] Build it: `/develop payment data model`
  - [x] Prisma spike (partial indexes, shadow database) and the identity and billing migrations (AC-1, AC-3, AC-6 to AC-9, AC-11)
  - [x] Payments and operations migrations with every composite key, live index and CHECK (AC-2, AC-4 to AC-9, AC-11)
  - [x] Reference data seed function wired into the test reset helper (AC-10)
  - [x] Counter check helper, constraint tests, CI drift check and AGENTS.md updates (AC-1 to AC-12)
  - [x] Refund integrity from the review: refund to allocation link, credit note and attempt rules, helper and tests (AC-6, AC-7, AC-12, AC-13)
  - [x] Review follow ups: stale model comments and a safer fault injection test (AC-13)
- [x] Verify it: `/check verify payment data model`
- [x] Test it: `/test payment data model`
- [x] Review it (fresh model): `/check review payment data model`
- [x] Document it: `/document payment data model`
Spec [0002](../specs/0002-payment-data-model/index.md) · code in `prisma/`

### 4. API contract and conventions · done
The shared rules for the two repos: `/api/v1`, error format, pagination, idempotency key header, validation failure shape, the OpenAPI document as the contract (a committed `openapi.json` snapshot with a CI drift check in both repos), and how the frontend gets typed access. CORS stays as it is, because the browser never calls the backend. Backend and frontend.
**Done when:** the OpenAPI document is served by the backend, includes the error and pagination shapes, and the frontend can call one documented endpoint with a typed client.
- [x] Design it (spec): `/architect API contract and conventions`
- [x] Build it: `/develop API contract and conventions`
  - [x] Spike and thin thread: generator without a database, Swagger routes, typed client and the audit log loader (AC-1 to AC-3, AC-8)
  - [x] Error contract on the backend and error mapping on the frontend (AC-3, AC-4, AC-8)
  - [x] List, idempotency and money rules (AC-5 to AC-7)
  - [x] CI drift checks in both repos (AC-9)
  - [x] Contract tests and API conventions docs (AC-10, AC-11)
- [x] Verify it: `/check verify API contract and conventions`
- [x] Test it: `/test API contract and conventions`
Spec [0003](../specs/0003-api-contract-conventions/index.md) · code in backend `src/common/` (errors, openapi, pipes, guards), `src/modules/auditLog/`, `openapi.json`; frontend `src/lib/apiClient.ts`, `src/lib/apiCall.ts`, `src/actions/auditLog/`, `openapi.json`

### 5. Design system and UI foundation · done
Visual direction, tokens in Light, Dark and System modes with a theme switch, base components and the three layouts (customer, staff, admin). Starts from a written `design.md`, and you approve the ten screens (five light, five dark) in the `/design` gallery at two review points. Stitch is optional reference only. Built on Headless UI with custom components, plus a fourth small sign in layout. The template has only a button, a text field and a toast, so tables, badges, cards, selects, dialogs, pagination and a navigation shell are new. Frontend.
**Done when:** `design.md` and the colour tokens in `globals.css` match each other in both light and dark and you have approved the ten gallery screens, the theme switch applies the saved choice before first paint, the base components handle focus and keyboard, and the three layouts render responsively.
- [x] Design it (spec): `/architect design system and UI foundation`
- [x] Build it: `/develop design system and UI foundation`
  - [x] Design direction, tokens in both modes, theme script and switch, contrast and scan tests, Button and the first gallery page, review point A (you approve the component sheet in light and dark) (AC-1 to AC-6, AC-11, AC-12, AC-15, AC-16)
  - [x] Money and status formatting, form controls and overlays (AC-4 to AC-7, AC-12, AC-16)
  - [x] Feedback parts, table primitives and the four shells with the theme switch, review point B (you approve the four shells in light and dark) (AC-1, AC-5, AC-8, AC-9, AC-15, AC-16)
  - [x] List query parser and the ported data table (AC-5, AC-10, AC-14)
  - [x] Full gallery checks in both modes, no flash and reduced motion checks, docs and AGENTS.md updates (AC-8, AC-9, AC-11, AC-13, AC-15, AC-16)
- [x] Verify it: `/check verify design system and UI foundation`
- [x] Test it: `/test design system and UI foundation`
Spec [0004](../specs/0004-design-system-ui-foundation/index.md) · code in `design.md`, `src/styles/globals.css`, `src/constants/theme.ts`, `src/lib/theme.ts`, `src/components/ui/` (incl. `dataTable/`), `src/components/shells/`, `src/components/design/`, `src/app/(customer|staff|admin|auth)/layout.tsx`, `src/app/design/`, `src/validations/listQuery.ts`

## Slice 1: Pay one invoice, end to end

### 6. Email and password sign in · needs a decision · GA
Register as a customer, sign in, sign out and refresh the session with short lived access tokens and rotating refresh tokens in a sessions table. Replaces the template's placeholder API key guard. Backend and frontend, with a protected route in the UI.
**Done when:** a customer can register, sign in, refresh and sign out; passwords use Argon2id; refresh tokens rotate and a reused one is rejected; the refresh token never reaches browser JavaScript; invalid credentials and unauthenticated calls are rejected and tested.
- [ ] Design it (spec): `/architect email and password sign in`

### 7. Customer invoices
Minimal customer, invoice, invoice item and service reference records (seeded), and a customer's own invoice list and detail. Backend and frontend.
**Done when:** a signed in customer sees only their own invoices and detail, another customer's invoice id returns not found, and empty and error states render.
- [ ] Build it: `/develop customer invoices`

### 8. Pay an invoice through Stripe · needs a decision · GA
The thinnest real payment thread. The customer starts a payment for an invoice, the backend creates one payment and one Stripe attempt through the common gateway interface, and the frontend shows checkout and a processing state. Idempotency key on creation. Status comes only from the backend, never from the redirect. Backend and frontend.
**Done when:** a customer can pay an invoice in Stripe test mode, a repeated request with the same idempotency key returns the same payment, the attempt keeps gateway, provider reference, amount, currency, status and timestamps, and a gateway timeout is handled and tested.
- [ ] Design it (spec): `/architect pay an invoice through Stripe`

### 9. Verified webhook to invoice allocation · needs a decision · GA
The core assignment workflow: accept a notification, verify the signature, store it durably, ignore duplicates, update the payment status in a transaction, and allocate to the invoice. The UI polls status until the backend confirms. Backend and frontend.
**Done when:** a valid Stripe event marks the payment paid and allocates it; a duplicate, delayed or out of order event changes nothing wrongly; an invalid signature is rejected; allocation never exceeds the amount due; the customer sees the confirmed status; each case is tested.
- [ ] Design it (spec): `/architect verified webhook to invoice allocation`

## Slice 2: Roles, staff and account safety

### 10. Roles, permissions and ownership checks · needs a decision · GA
The three roles, granular permission ids, permission guards and resource level checks, seeded role permissions. Backend, with role aware navigation in the frontend.
**Done when:** a customer cannot read another customer's invoice or payment, staff cannot change gateway routing, an admin can, unauthorized calls are rejected, and each is tested.
- [ ] Design it (spec): `/architect roles, permissions and ownership checks`

### 11. Branches and staff provisioning · GA
Branches, staff to branch assignment, and staff and admin accounts created only through an authorized admin workflow (no public sign up for those roles). Branch checks enforced on the backend. API only, screens are Deferred.
**Done when:** an admin can create a staff user and assign branches by API, staff see only records in their branches, public registration cannot create staff or admin, and the branch rule is tested.
- [ ] Build it: `/develop branches and staff provisioning`

### 12. Account recovery and session security · GA
Email verification, forgot and reset password, change password, session revocation, sign out from all devices, account status, login attempt protection and auth rate limits. Basic forms in the frontend. Backend and frontend.
**Done when:** verification and reset links work once and expire, a reset revokes sessions, repeated bad logins are limited, sign out everywhere ends all sessions, and each flow is tested.
- [ ] Build it: `/develop account recovery and session security`

### 13. Audit trail for security and payment events · needs a decision · GA
Extend the template audit log to record sign in, sign out, reset, role and gateway changes and every payment state change, and add an audit read endpoint behind `audit.read`. The template today records only create, update and delete and forbids any other write path, so this needs a decision. Backend.
**Done when:** security events and payment status changes each write an audit row in the same transaction where applicable, only holders of `audit.read` can read them, and no secrets are logged.
- [ ] Design it (spec): `/architect audit trail for security and payment events`

### 14. Staff payment search and failure review
Staff search payments in their branches, open payment details and review failures. Thin screens. Backend and frontend.
**Done when:** staff find payments by customer, invoice, status or provider reference within their branches only, open details with attempts, and see failed attempts; out of branch ids return not found.
- [ ] Build it: `/develop staff payment search and failure review`

## Slice 3: More gateways and routing

### 15. Razorpay gateway
Razorpay adapter behind the common interface: create, status, verify, refund, webhook signature and transaction details. Backend, with the Razorpay checkout in the frontend.
**Done when:** an invoice can be paid in Razorpay test mode, its webhook is signature verified and deduplicated, and adapter tests use mocked responses.
- [ ] Build it: `/develop Razorpay gateway`

### 16. Cashfree gateway
Cashfree adapter behind the same interface, same coverage as Razorpay. Backend, with the Cashfree checkout in the frontend.
**Done when:** an invoice can be paid in Cashfree test mode, its webhook is signature verified and deduplicated, and adapter tests use mocked responses.
- [ ] Build it: `/develop Cashfree gateway`

### 17. Gateway configuration and weighted routing · needs a decision · GA
Admin enables or disables gateways and sets weights; the backend picks the gateway from the customer's verified billing country. Outside India only Stripe is eligible. In India the weights apply among enabled gateways. Gateway health is recorded and shown, and an unhealthy gateway can be skipped for new attempts. Secrets never leave the server. Backend and frontend (admin screens).
**Done when:** weights are validated and persisted with each attempt, a country sent only by the frontend is ignored, international payments always use Stripe, a disabled gateway never receives new attempts, and the spread follows the weights in a test.
- [ ] Design it (spec): `/architect gateway configuration and weighted routing`

## Slice 4: Reliability and money movement

### 18. Background processing and outbox · needs a decision · GA
Move retryable work (webhook processing, reconciliation, provider calls) onto a queue with an outbox so no event is lost between a database commit and a job. Backend.
**Done when:** webhook processing runs in the background, a failed job retries safely without double allocation, and a restart does not lose events.
- [ ] Design it (spec): `/architect background processing and outbox`

### 19. Retry and multiple attempts · needs a decision · GA
Retry a failed payment with a new attempt, never silently switching a pending attempt's provider (reconcile the original first), and handle two attempts that both succeed: record both, allocate only up to the amount due, flag the excess for refund or review. Backend and frontend (retry button).
**Done when:** a retry creates a new attempt on the same payment, a pending attempt is reconciled before a replacement, a double success never over allocates and flags the excess, and each is tested.
- [ ] Design it (spec): `/architect retry and multiple attempts`

### 20. Reconciliation · needs a decision · GA
Check uncertain attempts against the provider and settle them. An admin can run it on a payment and a scheduled job covers stale pending attempts. Backend and frontend (admin action).
**Done when:** a payment stuck in an uncertain state is resolved from the provider's answer, the run is idempotent and audited, and `payments.reconcile` is required.
- [ ] Design it (spec): `/architect reconciliation`

### 21. Refunds · needs a decision · GA
Admin creates a full or partial refund through the provider adapter, refund status updates from webhooks, and excess collections can be refunded. API only, the refund screen is Deferred. Backend.
**Done when:** a refund cannot exceed what was collected, its status follows the provider's events, allocation and invoice balance stay correct, and `refunds.create` is required and tested.
- [ ] Design it (spec): `/architect refunds`

## Slice 5: Admin monitoring

### 22. Admin payment monitoring
Admin payment list, payment and attempt details, event history and gateway health, with a thin admin dashboard. Backend and frontend.
**Done when:** an admin can filter all payments, open a payment with every attempt and event, see recent gateway failures, and run reconcile from the details page.
- [ ] Build it: `/develop admin payment monitoring`

## Closing

### 23. Payment scenario test matrix · GA
Confirm every required scenario has a real test and fill the gaps: success, failure, duplicate request, duplicate, delayed and out of order webhook, invalid signature, gateway timeout, retry, refund, multiple successes, allocation limit, India weighted routing, international Stripe only, disabled gateway and reconciliation. Mocked providers only, no real money.
**Done when:** the matrix is in the docs, each row points at a passing test, and the suite runs in CI.
- [ ] Test it: `/test payment scenario matrix`

### 24. Docker and CI for both repos
Each repo runs on its own with Docker Compose (database, queue store, app), has health and readiness checks, an environment example, and a CI workflow for install, format, lint, type check, build and tests.
**Done when:** both repos start from a clean clone with the documented commands and CI is green.
- [ ] Build it: `/develop Docker and CI for both repos`

### 25. Documentation and assignment report
READMEs, the architecture, payment sequence and ER diagrams as editable Mermaid, auth and RBAC, adapters, routing, webhooks and reconciliation docs, route and role mapping, Stitch references, and the assignment report with assumptions, edge cases, transaction decisions, risks, monitoring, trade offs, limitations and the AI tool usage disclosure.
**Done when:** every item in your deliverables list exists in the right repo and the setup steps work as written.
- [ ] Document it: `/document documentation and assignment report`

### 26. Quality review and handover
Review payment correctness, authorization, database constraints, gateway failure handling, logs, responsive UI, Docker and CI, then record known limitations and what is left.
**Done when:** the review findings are fixed or listed as known limitations, and the handover note is in both repos.
- [ ] Review it: `/check review quality review and handover`

## Deferred
Out of scope for the current build pass, kept so the plan stays honest.
- **Branch, user and role permission management screens**: the admin API exists, only the screens wait · needs a decision
- **Audit log screen**: the read endpoint exists · needs a decision
- **Refund management screen**: refunds work by API
- **Staff dashboard, customer lookup and invoice lookup screens**: payment search covers the core need
- **Customer dashboard, change password and session management screens**: the invoice list is the landing page
- **Automatic health based gateway exclusion tuning**: health is recorded and shown, thresholds can wait · needs a decision

## Legend

**The decision box.** Every feature carries exactly one, the sub-task whose label ends with `(spec)`. Its wording varies (`Design it (spec)` normally, `Decide the stack (spec)` on Stack, repos and architecture), so skills locate it by that `(spec)` suffix, never by an exact label. Every other box is an execution box and `/architect` never ticks one.

**Feature lifecycle**: the scope updates as a feature moves; each row is what it shows and who sets it:

| State | Set by | The feature shows |
|---|---|---|
| `planned` · needs a decision | `/scope` | one box: `Design it (spec): /architect <feature>` |
| `in-progress` (designed) | **`/architect` at spec capture** | `Design it` ticked; spec linked; `Build it: /develop <feature>` + **2 to 5 milestones**; the tier's closing boxes (`Verify it` Alpha+, `Test it` Beta+, `Review it` + `Document it` GA); any surfaced follow up enrolled |
| `in-progress` (building) | `/develop` | milestone sub boxes tick one by one; code pointer filled |
| `in-progress` (verified) | `/check verify` | `Build it` + milestones ticked; `Verify it` ticked |
| `done` | **you, when you decide it is** (any skill sets it when you say so); `/sync` reconciles | boxes you ran ticked, skipped ones marked skipped; the tier's last stage (`Prototype` → after `/develop`; `Alpha` → after `/check verify`; `Beta`/`GA` → after `/test`) is the suggested point to call it done; `/sync` captures conventions |

- **Next step** = the first unticked box (always a command or a tracked milestone).
- **needs a decision** = run `/architect` first; otherwise straight to `/develop` (or `/audit` for standards and tooling). The tag drops once the spec is captured.
- **Atomic build tasks live in the spec's `## Build plan`, not here**: the scope carries only the milestone rollup.
- **Status** `planned` → `in-progress` → `done`, plus `existing` (pre workflow) and `dropped` (de scoped, kept for history).
- **Approach tag** beside a heading (e.g. `· Facade`) overrides the project default for that feature; no tag = inherits it.
- **Workflow tier tag** beside a heading (e.g. `· GA`, `· Prototype`) sets that one feature's rigor above or below the project default; no tag inherits the default. It decides the feature's check boxes and each skill's next suggestion.
- **Workflow** (header line) is the project default, what runs after `/develop`: **Prototype** = nothing (trust develop's own build time self check); **Alpha** = `/check verify`; **Beta** = `/check verify` then `/test`; **GA** = adds a fresh model `/check review` then `/document`. A feature built on an unratified decision (an `Assumed` spec) stays flagged, but that never blocks `done`.
- **Pointer line** (`spec <n> · code in <path>`): the spec link added by `/architect`, the code path by `/develop`.
