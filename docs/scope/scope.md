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
| 3 | Payment data model | Foundation | done |
| 4 | API contract and conventions | Foundation | done |
| 5 | Design system and UI foundation | Foundation | done |
| 6 | Email and password sign in | Slice 1 | in-progress |
| 7 | Customer invoices | Slice 1 | in-progress |
| 8 | Pay an invoice through Stripe | Slice 1 | in-progress |
| 9 | Verified webhook to invoice allocation | Slice 1 | in-progress |
| 10 | Roles, permissions and ownership checks | Slice 2 | in-progress |
| 11 | Branches and staff provisioning | Slice 2 | in-progress |
| 12 | Account recovery and session security | Slice 2 | in-progress |
| 13 | Audit trail for security and payment events | Slice 2 | in-progress |
| 14 | Staff payment search and failure review | Slice 2 | in-progress |
| 15 | Razorpay gateway | Slice 3 | in-progress |
| 16 | Cashfree gateway | Slice 3 | in-progress |
| 17 | Gateway configuration and weighted routing | Slice 3 | in-progress |
| 18 | Background processing and outbox | Slice 4 | in-progress |
| 19 | Retry and multiple attempts | Slice 4 | in-progress |
| 20 | Reconciliation | Slice 4 | in-progress |
| 21 | Refunds | Slice 4 | in-progress |
| 22 | Admin payment monitoring | Slice 5 | in-progress |
| 23 | Payment scenario test matrix | Closing | done |
| 24 | Docker and CI for both repos | Closing | done |
| 25 | Documentation and assignment report | Closing | done |
| 26 | Quality review and handover | Closing | done |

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

### 3. Payment data model · done · GA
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

### 6. Email and password sign in · in-progress · GA
Register as a customer, sign in, sign out and refresh the session with short lived access tokens and rotating refresh tokens in a sessions table. Replaces the template's placeholder API key guard. Backend and frontend, with a protected route in the UI.
**Done when:** a customer can register, sign in, refresh and sign out; passwords use Argon2id; refresh tokens rotate and a reused one is rejected; the refresh token never reaches browser JavaScript; invalid credentials and unauthenticated calls are rejected and tested.
- [x] Design it (spec): `/architect email and password sign in`
- [x] Build it: `/develop email and password sign in`
  - [x] Thin thread: config, password and token services, register, sign in and `me`, the access token guard, trusted forwarded identity, and the first sign in page (AC-1 to AC-7, AC-11, AC-12, AC-14 to AC-17, AC-20)
  - [x] Sessions that last and end safely: refresh, grace and reuse, logout, the `proxy.ts` refresh, the user menu and protected pages (AC-8 to AC-10, AC-15, AC-18, AC-19, AC-21, AC-22)
  - [x] Abuse limits: the four named rate limits (AC-13)
  - [x] Register page, accessibility and hardening: register form, show password button, leak tests, docs (AC-2, AC-5, AC-15, AC-17, AC-20, AC-22)
  - [x] Review changes (spec update 2026-12-05): address key for rate limits (IPv6 /64), trusted proxy hop count, call time limit, repeats get no new refresh token, three way user lookup, `requireUser()` in each page (AC-13, AC-14, AC-18, AC-19, AC-21, AC-23)
- [ ] Verify it: `/check verify email and password sign in`
- [ ] Test it: `/test email and password sign in`
- [ ] Review it (fresh model): `/check review email and password sign in`
- [ ] Document it: `/document email and password sign in`
Spec [0005](../specs/0005-email-password-sign-in/index.md) · code in `src/modules/auth/`, `src/common/auth/`, `src/common/guards/accessToken.guard.ts` (backend); `src/proxy.ts`, `src/actions/auth/`, `src/components/auth/`, `src/app/(auth)/` (frontend)

### 7. Customer invoices · in-progress
Minimal customer, invoice, invoice item and service reference records (seeded), and a customer's own invoice list and detail. Backend and frontend.
**Done when:** a signed in customer sees only their own invoices and detail, another customer's invoice id returns not found, and empty and error states render.
- [x] Design it (spec): `/architect scope rows 7 to 11 as one batch`
- [x] Build it: `/develop customer invoices`
  - [x] Seed: demo branches, customers, invoices, the paid invoice's payment set, staff and admin, plus the first admin bootstrap (AC-5, AC-9)
  - [x] Backend: invoice list and detail with customer scope, tests, OpenAPI (AC-1 to AC-4, AC-6)
  - [x] Frontend: invoice list and detail pages, empty, error and not found states (AC-7, AC-8)
- [x] Verify it: `/check verify customer invoices`
- [ ] Test it: `/test customer invoices`
Spec [0006](../specs/0006-invoicing-payments-access/index.md), child [0001-customer-invoices](../specs/0006-invoicing-payments-access/0001-customer-invoices.md) · code in `src/modules/invoices/`, `src/seed.ts` (backend), `src/app/(customer)/invoices/` (frontend)

### 8. Pay an invoice through Stripe · in-progress · GA
The thinnest real payment thread. The customer starts a payment for an invoice, the backend creates one payment and one Stripe attempt through the common gateway interface, and the frontend shows checkout and a processing state. Idempotency key on creation. Status comes only from the backend, never from the redirect. Backend and frontend.
**Done when:** a customer can pay an invoice in Stripe test mode, a repeated request with the same idempotency key returns the same payment, the attempt keeps gateway, provider reference, amount, currency, status and timestamps, and a gateway timeout is handled and tested.
- [x] Design it (spec): `/architect pay an invoice through Stripe`
- [x] Build it: `/develop pay an invoice through Stripe`
  - [x] Gateway seam: adapter interface, timeout helper, fake adapter, in transaction audit call (AC-7, AC-9)
  - [x] Stripe adapter and `POST /payments` with idempotency, retry and stuck attempt handling (AC-1 to AC-7)
  - [x] Frontend Pay button and server action (AC-8)
- [ ] Verify it: `/check verify pay an invoice through Stripe`
- [ ] Test it: `/test pay an invoice through Stripe`
- [ ] Review it (fresh model): `/check review pay an invoice through Stripe`
- [ ] Document it: `/document pay an invoice through Stripe`
Spec [0006](../specs/0006-invoicing-payments-access/index.md), child [0002-pay-invoice-stripe](../specs/0006-invoicing-payments-access/0002-pay-invoice-stripe.md) · code in `src/modules/payments/`, `src/modules/gateways/` (backend), `src/app/(customer)/invoices/` (frontend)

### 9. Verified webhook to invoice allocation · in-progress · GA
The core assignment workflow: accept a notification, verify the signature, store it durably, ignore duplicates, update the payment status in a transaction, and allocate to the invoice. The UI polls status until the backend confirms. Backend and frontend.
**Done when:** a valid Stripe event marks the payment paid and allocates it; a duplicate, delayed or out of order event changes nothing wrongly; an invalid signature is rejected; allocation never exceeds the amount due; the customer sees the confirmed status; each case is tested.
- [x] Design it (spec): `/architect verified webhook to invoice allocation`
- [x] Build it: `/develop verified webhook to invoice allocation`
  - [x] Webhook route, signature check, store and process in one transaction (AC-1 to AC-3)
  - [x] Event rules: success, failure, late, duplicate, mismatch, allocation caps (AC-4 to AC-9)
  - [x] Payment status endpoint, status page and refresh polling (AC-10, AC-11)
- [ ] Verify it: `/check verify verified webhook to invoice allocation`
- [ ] Test it: `/test verified webhook to invoice allocation`
- [ ] Review it (fresh model): `/check review verified webhook to invoice allocation`
- [ ] Document it: `/document verified webhook to invoice allocation`
Spec [0006](../specs/0006-invoicing-payments-access/index.md), child [0003-webhook-allocation](../specs/0006-invoicing-payments-access/0003-webhook-allocation.md) · code in `src/modules/webhooks/`, `src/modules/payments/` (backend), `src/app/(customer)/payments/` (frontend)

## Slice 2: Roles, staff and account safety

### 10. Roles, permissions and ownership checks · in-progress · GA
The three roles, granular permission ids, permission guards and resource level checks, seeded role permissions. Backend, with role aware navigation in the frontend.
**Done when:** a customer cannot read another customer's invoice or payment, staff cannot change gateway routing, an admin can, unauthorized calls are rejected, and each is tested.
- [x] Design it (spec): `/architect roles, permissions and ownership checks`
- [x] Build it: `/develop roles, permissions and ownership checks`
  - [x] Permission seed, `@RequirePermission`, `PermissionGuard`, `permissions` on `AuthContext` (AC-1, AC-2)
  - [x] Scope service, replace the stand ins, gateways read route, fail closed scan (AC-3 to AC-6, AC-8)
  - [x] Frontend role aware pages and shells (AC-7)
- [ ] Verify it: `/check verify roles, permissions and ownership checks`
- [ ] Test it: `/test roles, permissions and ownership checks`
- [ ] Review it (fresh model): `/check review roles, permissions and ownership checks`
- [ ] Document it: `/document roles, permissions and ownership checks`
Spec [0006](../specs/0006-invoicing-payments-access/index.md), child [0004-roles-permissions-ownership](../specs/0006-invoicing-payments-access/0004-roles-permissions-ownership.md) · code in `src/common/guards/`, `src/common/decorators/`, `src/common/auth/` (backend), `src/actions/auth/requireUser.ts` (frontend)

### 11. Branches and staff provisioning · in-progress · GA
Branches, staff to branch assignment, and staff and admin accounts created only through an authorized admin workflow (no public sign up for those roles). Branch checks enforced on the backend. API only, screens are Deferred.
**Done when:** an admin can create a staff user and assign branches by API, staff see only records in their branches, public registration cannot create staff or admin, and the branch rule is tested.
- [x] Design it (spec): `/architect scope rows 7 to 11 as one batch`
- [x] Build it: `/develop branches and staff provisioning`
  - [x] Branches module (AC-4)
  - [x] Users module: create staff and admin, replace branches, list (AC-1 to AC-3, AC-5, AC-6)
  - [x] Audit rows, staff scope end to end, OpenAPI and frontend types (AC-7)
- [ ] Verify it: `/check verify branches and staff provisioning`
- [ ] Test it: `/test branches and staff provisioning`
- [ ] Review it (fresh model): `/check review branches and staff provisioning`
- [ ] Document it: `/document branches and staff provisioning`
Spec [0006](../specs/0006-invoicing-payments-access/index.md), child [0005-branches-staff-provisioning](../specs/0006-invoicing-payments-access/0005-branches-staff-provisioning.md) · code in `src/modules/branches/`, `src/modules/users/` (backend)

### 12. Account recovery and session security · in-progress · GA
Email verification, forgot and reset password, change password, session revocation, sign out from all devices, account status, login attempt protection and auth rate limits. Basic forms in the frontend. Backend and frontend.
**Done when:** verification and reset links work once and expire, a reset revokes sessions, repeated bad logins are limited, sign out everywhere ends all sessions, and each flow is tested.
- [x] Design it (spec): `/architect scope rows 12 to 15 as one batch`
- [x] Build it: `/develop account recovery and session security` (build after row 13, which adds the audit actions it writes)
  - [x] Mail service, one time token service, verify email and resend, `emailVerified` (AC-1 to AC-3, AC-13)
  - [x] Forgot and reset password, change password, sign out everywhere (AC-4 to AC-7)
  - [x] Login lockout, suspend and reactivate, auth rate limits (AC-8 to AC-10)
  - [x] Frontend auth pages, `/account` and the verify notice (AC-11)
- [ ] Verify it: `/check verify account recovery and session security`
- [ ] Test it: `/test account recovery and session security`
- [ ] Review it (fresh model): `/check review account recovery and session security`
- [ ] Document it: `/document account recovery and session security`
Spec [0007](../specs/0007-account-audit-search-razorpay/index.md), child [0002-account-recovery-session-security](../specs/0007-account-audit-search-razorpay/0002-account-recovery-session-security.md) · code in `src/modules/auth/`, `src/modules/mail/` (backend), `src/app/(auth)/`, `src/app/(customer)/account/` (frontend)

### 13. Audit trail for security and payment events · in-progress · GA
Extend the template audit log to record sign in, sign out, reset, role and gateway changes and every payment state change, and add an audit read endpoint behind `audit.read`. The template today records only create, update and delete and forbids any other write path, so this needs a decision. Backend.
**Done when:** security events and payment status changes each write an audit row in the same transaction where applicable, only holders of `audit.read` can read them, and no secrets are logged.
- [x] Design it (spec): `/architect scope rows 12 to 15 as one batch`
- [x] Build it: `/develop audit trail for security and payment events` (build first in this slice)
  - [x] Migration for the event actions, actor override, redaction (AC-1 to AC-3)
  - [x] Register, sign in, sign out and reuse detection rows (AC-4, AC-8, AC-9)
  - [x] Close the two missing payment audit rows, the actor filter, tests and leak scan (AC-5 to AC-7)
- [ ] Verify it: `/check verify audit trail for security and payment events`
- [ ] Test it: `/test audit trail for security and payment events`
- [ ] Review it (fresh model): `/check review audit trail for security and payment events`
- [ ] Document it: `/document audit trail for security and payment events`
Spec [0007](../specs/0007-account-audit-search-razorpay/index.md), child [0001-audit-trail](../specs/0007-account-audit-search-razorpay/0001-audit-trail.md) · code in `src/modules/auditLog/`, `src/modules/auth/`, `src/modules/payments/` (backend)

### 14. Staff payment search and failure review · in-progress
Staff search payments in their branches, open payment details and review failures. Thin screens. Backend and frontend.
**Done when:** staff find payments by customer, invoice, status or provider reference within their branches only, open details with attempts, and see failed attempts; out of branch ids return not found.
- [x] Design it (spec): `/architect scope rows 12 to 15 as one batch`
- [x] Build it: `/develop staff payment search and failure review`
  - [x] Payment list with filters and the review route (AC-1 to AC-6)
  - [x] API tests and OpenAPI (AC-1 to AC-6, AC-8)
  - [x] Frontend `/staff/payments` list and `/staff/payments/[id]` review (AC-7)
- [ ] Verify it: `/check verify staff payment search and failure review`
- [ ] Test it: `/test staff payment search and failure review`
Spec [0007](../specs/0007-account-audit-search-razorpay/index.md), child [0003-staff-payment-search](../specs/0007-account-audit-search-razorpay/0003-staff-payment-search.md) · code in `src/modules/payments/` (backend), `src/app/(staff)/staff/payments/` (frontend)

## Slice 3: More gateways and routing

### 15. Razorpay gateway · in-progress
Razorpay adapter behind the common interface: create, status, verify, refund, webhook signature and transaction details. Backend, with the Razorpay checkout in the frontend.
**Done when:** an invoice can be paid in Razorpay test mode, its webhook is signature verified and deduplicated, and adapter tests use mocked responses.
- [x] Design it (spec): `/architect scope rows 12 to 15 as one batch`
- [x] Build it: `/develop Razorpay gateway`
  - [x] Gateway neutral payment creation and webhook route, `chooseGateway`, header based `verifyWebhook` (AC-5, AC-7, AC-8)
  - [x] Razorpay adapter: Payment Link create with lookup first (AC-1 to AC-4)
  - [x] Razorpay webhook, tests and OpenAPI (AC-6)
  - [x] Frontend checkout address allow list (AC-9)
- [ ] Verify it: `/check verify Razorpay gateway`
- [ ] Test it: `/test Razorpay gateway`
Spec [0007](../specs/0007-account-audit-search-razorpay/index.md), child [0004-razorpay-gateway](../specs/0007-account-audit-search-razorpay/0004-razorpay-gateway.md) · code in `src/modules/gateways/adapters/razorpay/`, `src/modules/webhooks/` (backend), `src/constants/payments.ts` (frontend)

### 16. Cashfree gateway · in-progress
Cashfree adapter behind the same interface, same coverage as Razorpay. Backend, with the Cashfree checkout in the frontend.
**Done when:** an invoice can be paid in Cashfree test mode, its webhook is signature verified and deduplicated, and adapter tests use mocked responses.
- [x] Design it (spec): `/architect scope rows 16 to 22 as one batch`
- [x] Build it: `/develop Cashfree gateway`
  - [x] Cashfree adapter, signed webhook, config, tests (A-AC-1 to A-AC-3)
  - [x] Frontend checkout allow list (A-AC-4)
- [ ] Verify it: `/check verify Cashfree gateway`
- [ ] Test it: `/test Cashfree gateway`
Spec [0008](../specs/0008-gateways-reliability-refunds-monitoring/index.md), part A · code in `src/modules/gateways/adapters/cashfree/` (backend), `src/constants/payments.ts` (frontend)

### 17. Gateway configuration and weighted routing · in-progress · GA
Admin enables or disables gateways and sets weights; the backend picks the gateway from the customer's verified billing country. Outside India only Stripe is eligible. In India the weights apply among enabled gateways. Gateway health is recorded and shown, and an unhealthy gateway can be skipped for new attempts. Secrets never leave the server. Backend and frontend (admin screens).
**Done when:** weights are validated and persisted with each attempt, a country sent only by the frontend is ignored, international payments always use Stripe, a disabled gateway never receives new attempts, and the spread follows the weights in a test.
- [x] Design it (spec): `/architect scope rows 16 to 22 as one batch`
- [x] Build it: `/develop gateway configuration and weighted routing`
  - [x] Health recording and weighted `RoutingService` (B-AC-2 to B-AC-4)
  - [x] `PUT /gateways/:gateway` with health in the list (B-AC-1)
- [ ] Verify it: `/check verify gateway configuration and weighted routing`
- [ ] Test it: `/test gateway configuration and weighted routing`
- [ ] Review it (fresh model): `/check review gateway configuration and weighted routing`
- [ ] Document it: `/document gateway configuration and weighted routing`
Spec [0008](../specs/0008-gateways-reliability-refunds-monitoring/index.md), part B · code in `src/modules/gateways/` (backend)

## Slice 4: Reliability and money movement

### 18. Background processing and outbox · in-progress · GA
Move retryable work (webhook processing, reconciliation, provider calls) onto a queue with an outbox so no event is lost between a database commit and a job. Backend.
**Done when:** webhook processing runs in the background, a failed job retries safely without double allocation, and a restart does not lose events.
- [x] Design it (spec): `/architect scope rows 16 to 22 as one batch`
- [x] Build it: `/develop background processing and outbox`
  - [x] Outbox service and worker with retries and dead rows (C-AC-1 to C-AC-3)
  - [x] Requeue route and the dead job list (C-AC-5); mail stays direct, see the spec
- [ ] Verify it: `/check verify background processing and outbox`
- [ ] Test it: `/test background processing and outbox`
- [ ] Review it (fresh model): `/check review background processing and outbox`
- [ ] Document it: `/document background processing and outbox`
Spec [0008](../specs/0008-gateways-reliability-refunds-monitoring/index.md), part C · code in `src/modules/outbox/` (backend)

### 19. Retry and multiple attempts · in-progress · GA
Retry a failed payment with a new attempt, never silently switching a pending attempt's provider (reconcile the original first), and handle two attempts that both succeed: record both, allocate only up to the amount due, flag the excess for refund or review. Backend and frontend (retry button).
**Done when:** a retry creates a new attempt on the same payment, a pending attempt is reconciled before a replacement, a double success never over allocates and flags the excess, and each is tested.
- [x] Design it (spec): `/architect scope rows 16 to 22 as one batch`
- [x] Build it: `/develop retry and multiple attempts`
  - [x] Reconcile a pending attempt before a retry (D-AC-1, D-AC-2)
  - [x] Double success, and the Try again button (D-AC-3, D-AC-4)
- [ ] Verify it: `/check verify retry and multiple attempts`
- [ ] Test it: `/test retry and multiple attempts`
- [ ] Review it (fresh model): `/check review retry and multiple attempts`
- [ ] Document it: `/document retry and multiple attempts`
Spec [0008](../specs/0008-gateways-reliability-refunds-monitoring/index.md), part D · code in `src/modules/payments/` (backend and frontend)

### 20. Reconciliation · in-progress · GA
Check uncertain attempts against the provider and settle them. An admin can run it on a payment and a scheduled job covers stale pending attempts. Backend and frontend (admin action).
**Done when:** a payment stuck in an uncertain state is resolved from the provider's answer, the run is idempotent and audited, and `payments.reconcile` is required.
- [x] Design it (spec): `/architect scope rows 16 to 22 as one batch`
- [x] Build it: `/develop reconciliation`
  - [x] `fetchStatus` on the three adapters (E-AC-1)
  - [x] Reconcile service, route and scheduled producer (E-AC-2 to E-AC-4)
- [ ] Verify it: `/check verify reconciliation`
- [ ] Test it: `/test reconciliation`
- [ ] Review it (fresh model): `/check review reconciliation`
- [ ] Document it: `/document reconciliation`
Spec [0008](../specs/0008-gateways-reliability-refunds-monitoring/index.md), part E · code in `src/modules/payments/` (backend)

### 21. Refunds · in-progress · GA
Admin creates a full or partial refund through the provider adapter, refund status updates from webhooks, and excess collections can be refunded. API only, the refund screen is Deferred. Backend.
**Done when:** a refund cannot exceed what was collected, its status follows the provider's events, allocation and invoice balance stay correct, and `refunds.create` is required and tested.
- [x] Design it (spec): `/architect scope rows 16 to 22 as one batch`
- [x] Build it: `/develop refunds`
  - [x] Create a refund with the cap and allocation split (F-AC-1, F-AC-2)
  - [x] Adapter refunds and the outbox handler (F-AC-3)
  - [x] Refund events, reversal, credit note and list route (F-AC-4, F-AC-5)
- [ ] Verify it: `/check verify refunds`
- [ ] Test it: `/test refunds`
- [ ] Review it (fresh model): `/check review refunds`
- [ ] Document it: `/document refunds`
Spec [0008](../specs/0008-gateways-reliability-refunds-monitoring/index.md), part F · code in `src/modules/refunds/` (backend)

## Slice 5: Admin monitoring

### 22. Admin payment monitoring · in-progress
Admin payment list, payment and attempt details, event history and gateway health, with a thin admin dashboard. Backend and frontend.
**Done when:** an admin can filter all payments, open a payment with every attempt and event, see recent gateway failures, and run reconcile from the details page.
- [x] Design it (spec): `/architect scope rows 16 to 22 as one batch`
- [x] Build it: `/develop admin payment monitoring`
  - [x] Admin overview route (G-AC-2)
  - [x] Admin payments list and detail with reconcile and refund (G-AC-1)
  - [x] Admin dashboard and gateways page (G-AC-2 to G-AC-4)
- [ ] Verify it: `/check verify admin payment monitoring`
- [ ] Test it: `/test admin payment monitoring`
Spec [0008](../specs/0008-gateways-reliability-refunds-monitoring/index.md), part G · code in `src/modules/admin/` (backend), `src/app/(admin)/` (frontend)

## Closing

### 23. Payment scenario test matrix · done · GA
Confirm every required scenario has a real test and fill the gaps: success, failure, duplicate request, duplicate, delayed and out of order webhook, invalid signature, gateway timeout, retry, refund, multiple successes, allocation limit, India weighted routing, international Stripe only, disabled gateway and reconciliation. Mocked providers only, no real money.
**Done when:** the matrix is in the docs, each row points at a passing test, and the suite runs in CI.
- [x] Test it: `/test payment scenario matrix` (matrix in [docs/testing/payment-scenario-matrix.md](../testing/payment-scenario-matrix.md))

### 24. Docker and CI for both repos · done
Each repo runs on its own with Docker Compose (database, queue store, app), has health and readiness checks, an environment example, and a CI workflow for install, format, lint, type check, build and tests.
**Done when:** both repos start from a clean clone with the documented commands and CI is green.
- [x] Build it: `/develop Docker and CI for both repos` (backend `docker compose --profile app up --build --wait`, frontend `docker compose up --build --wait`, CI validates both compose files)

### 25. Documentation and assignment report · done
READMEs, the architecture, payment sequence and ER diagrams as editable Mermaid, auth and RBAC, adapters, routing, webhooks and reconciliation docs, route and role mapping, Stitch references, and the assignment report with assumptions, edge cases, transaction decisions, risks, monitoring, trade offs, limitations and the AI tool usage disclosure.
**Done when:** every item in your deliverables list exists in the right repo and the setup steps work as written.
- [x] Document it: `/document documentation and assignment report` (see [docs/guides](../guides/))

### 26. Quality review and handover · done
Review payment correctness, authorization, database constraints, gateway failure handling, logs, responsive UI, Docker and CI, then record known limitations and what is left.
**Done when:** the review findings are fixed or listed as known limitations, and the handover note is in both repos.
- [x] Review it: `/check review quality review and handover` (see [docs/guides/quality-review-and-handover.md](../guides/quality-review-and-handover.md))

## Deferred
Out of scope for the current build pass, kept so the plan stays honest.
- **Branch, user and role permission management screens**: the admin API exists, only the screens wait · needs a decision
- **Audit log screen**: the read endpoint exists · needs a decision
- **Refund management screen**: refunds work by API
- **Staff dashboard, customer lookup and invoice lookup screens**: payment search covers the core need
- **Customer dashboard, change password and session management screens**: the invoice list is the landing page
- **Automatic health based gateway exclusion tuning**: health is recorded and shown, thresholds can wait · needs a decision
- **Per user rate limits and a shared rate limit store**: row 6 limits by client IP and keeps counts in memory, so more than one backend instance needs a shared store · from spec 0005
- **A name for staff and admin users**: the user menu shows their email until a name column exists · from spec 0005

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
