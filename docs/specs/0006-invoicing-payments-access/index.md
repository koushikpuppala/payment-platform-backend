# 0006. Invoices, Stripe payment, webhook allocation, permissions and staff

**Date**: 2026-12-06
**Status**: In Progress

## Summary

This umbrella designs scope rows 7 to 11 as one slice: a customer sees their invoices, pays one through Stripe's hosted checkout, a verified Stripe notice (a webhook) marks it paid, and then permissions and staff accounts lock down who can see what. The big structure (tables, money rules, idempotency, webhook handling) is already decided in specs 0001 to 0003, so this spec adds only the rules those left open. It is built in order, row 7 first, so one real payment works end to end before access control is tightened.

## Structure

| Child | Row | What it decides |
| --- | --- | --- |
| [0001 Customer invoices](0001-customer-invoices.md) | 7 | seeded demo data, invoice list and detail, customer scoping |
| [0002 Pay an invoice through Stripe](0002-pay-invoice-stripe.md) | 8 | Checkout Session flow, the payment and attempt, the start payment screen |
| [0003 Verified webhook to invoice allocation](0003-webhook-allocation.md) | 9 | signature check, event handling, allocation, late events, status polling |
| [0004 Roles, permissions and ownership](0004-roles-permissions-ownership.md) | 10 | permission keys, guard, scope rule, role aware pages |
| [0005 Branches and staff provisioning](0005-branches-staff-provisioning.md) | 11 | branch and staff APIs, branch scoping for staff |

## Requirements

Each child carries its own acceptance criteria (`AC-1` onward inside that child), because the rows ship and verify one at a time. This index holds only what crosses children.

**Cross child acceptance criteria**:
- **AC-1**: One real invoice payment works end to end in Stripe test mode: seeded invoice, customer pays on Stripe's page, the webhook marks the payment paid and allocates it, and the customer's status page shows paid, with every step done by children 0001 to 0003 alone.
- **AC-2**: After child 0004, the same flow still works for a customer, and a customer, staff user and admin each get exactly the access in the matrix below, with no route left on the old `@RequireRole` stand ins.
- **AC-3**: Every new money or access changing write (payment creation, allocation, user creation, branch change) is audited in the same transaction as the change, using the new in transaction audit call `AuditLogService.recordInTransaction(tx, entries)`, added in row 8 (the current service only has `recordChange`, which opens its own transaction).

## Decision

**Chosen option**: Option 2, one umbrella with five ordered children, built Tracer Bullet style.

Stripe Checkout Sessions (hosted page), payments for the full outstanding balance only, permissions as granular keys behind one guard with a separate row scope rule, and admin set initial passwords for staff.

**Implementation skills**: `stripe-best-practices` (`stripe/ai`, `.claude/skills/stripe-best-practices/`) · `prisma-client-api` (`prisma/skills`, `.claude/skills/prisma-client-api/`) · `nestjs-production` (`nestjs/agent-skills`, `.claude/skills/nestjs-production/`) · `openapi-swagger-nestjs` (`davidcastagnetoa/skills`, `.claude/skills/openapi-swagger-nestjs/`)

## Cross child contract

**Permission keys and who holds them** (seeded by child 0004; `permissions.key`, `role_permissions`):

| Key | customer | staff | admin |
| --- | --- | --- | --- |
| `invoices.read` | yes | yes | yes |
| `payments.create` | yes | no | no |
| `payments.read` | yes | yes | yes |
| `payments.reconcile` | no | yes | yes |
| `refunds.create` | no | yes | yes |
| `gateways.manage` | no | no | yes |
| `users.manage` | no | no | yes |
| `branches.manage` | no | no | yes |
| `audit.read` | no | no | yes |

`payments.reconcile` and `refunds.create` are seeded now so later rows (14, 17, 21) only use them.

**Row scope rule** (who may see which rows; separate from the permission, which says what a role may do at all). One `AccessScopeService` answers it for every invoice and payment read and write:
- customer: rows where `customer_id` is the caller's own customer (`customers.user_id`).
- staff: rows whose `branch_id` is in the caller's `user_branches`.
- admin: all rows.
- A row outside the scope answers `404 NOT_FOUND`, the same as a missing id, so existence never leaks. A missing permission answers `403 FORBIDDEN`.
- Until child 0004 lands, child 0001 and 0002 routes use `@RequireRole('customer')` as a stand in (the same pattern the audit log routes use today).

**New error codes** (add to `ERROR_CODES` in the same change as the route that throws each; never type a status next to a code):

| Code | Status | Thrown by |
| --- | --- | --- |
| `INVOICE_NOT_PAYABLE` | 409 | create payment on an invoice that is not `open` or has nothing outstanding |
| `GATEWAY_TIMEOUT` | 504 | the provider call hit `GATEWAY_TIMEOUT_MS` |
| `GATEWAY_ERROR` | 502 | the provider refused or failed the call |
| `WEBHOOK_SIGNATURE_INVALID` | 400 | webhook signature check failed |
| `BRANCH_NOT_FOUND`, `BRANCH_INACTIVE` | 404, 409 | child 0005 |
| `ROLE_NOT_ALLOWED` | 422 | child 0005, creating a user with a role other than staff or admin |

**New configuration** (add each to `Configuration` and `.env.example`):
- `APP_BASE_URL`: the public address of the Next site, used to build Stripe's success and cancel return addresses (default `http://localhost:3000`).
- `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`: from spec 0001 (required when Stripe is enabled).
- `GATEWAY_TIMEOUT_MS`: from spec 0001. (`WEBHOOK_BODY_LIMIT` is dropped for now: the global JSON limit of 100kb is far above a Checkout event, and it runs first anyway.)
- `SEED_DEMO_DATA` (default `false`) and `SEED_DEMO_PASSWORD`: demo customers, invoices, branches, one staff user and one admin. The password is required when demo data is on, and demo data is refused when `NODE_ENV=production`.
- `SEED_ADMIN_EMAIL` and `SEED_ADMIN_PASSWORD`: when both are set (demo data off or on, production allowed), the seed creates one admin idempotently, so a real database has a first admin who can call `POST /users`. The password follows the register rules and is never logged.

## Amendments to accepted specs

Three rules here amend earlier specs on purpose, and the builder follows these:
- **Spec 0001 rule 17 and spec 0002 (a timed out create stays `pending`)**: for a Checkout create that times out or is refused, the attempt is marked `failed` and the payment `failed`, because a session URL the customer never saw cannot be paid. A late success event for that attempt is still handled (child 0003 AC-7).
- **Spec 0002 lock section (store the event in its own short transaction first)**: the webhook stores and processes in one transaction. It inserts the event with null ids, locks invoice, payment, attempt in that order, then fills the ids. A processing failure rolls everything back and Stripe retries.
- **`PaymentEventOutcome` mapping**: the existing enum (`applied`, `duplicate_state`, `stale`, `unmatched`, `failed`) is used as is, with no schema change. See child 0003 AC-6 to AC-8 for which case uses which value.

## Build plan

Ordered by the Tracer Bullet approach: a real payment first, access control tightened after. Tasks are written into each scope row too.

1. Row 7, backend and frontend: child 0001 build plan, satisfies child 0001 **AC-1** to **AC-8**
2. Row 8, backend and frontend: child 0002 build plan, satisfies child 0002 **AC-1** to **AC-9**
3. Row 9, backend and frontend: child 0003 build plan, satisfies child 0003 **AC-1** to **AC-11**, and cross child **AC-1**
4. Row 10, backend and frontend: child 0004 build plan, satisfies child 0004 **AC-1** to **AC-8**, and cross child **AC-2**
5. Row 11, backend (API only): child 0005 build plan, satisfies child 0005 **AC-1** to **AC-7**
6. Row 8 adds `recordInTransaction(tx, entries)` to `AuditLogService` (money services always open their own `$transaction`, whatever the audit setting), then rows 8, 9 and 11 call it for payment creation, allocation, user creation and branch changes, satisfies cross child **AC-3**

## Consequences

**Positive**:
- A real payment exists early, so the riskiest code (Stripe, webhooks, allocation) is proven before access control is layered on.
- Hosted Checkout keeps card data off your servers and pages, which keeps the compliance scope small.
- One permission guard plus one scope service gives a single place to review who can see what.

**Negative / tradeoffs**:
- Rows 7 and 8 ship with a temporary role check that row 10 must replace everywhere, so a missed route would stay on the old check. A scan test in row 10 guards this.
- Full balance payments only, so a customer cannot part pay an invoice until a later row adds it.
- Staff have an admin set initial password with no forced change, so the admin knows it until the staff user changes it (follow up below).

**Neutral**:
- No schema change is needed: every table is already in specs 0002 migrations. Row 10 and the demo seed add data only.
- Adding `@RequirePermission` means `req.auth` now carries the role's permission keys, loaded with the user on each request.

## Follow-up

- [ ] Forced password change at first sign in for admin created users (needs a `must_change_password` flag on `users`, a schema change, so it is its own decision).
- [ ] Partial payments and a customer chosen amount (needs minimum rules and more allocation cases).
- [ ] An admin create invoice API (and the invoice number generator that spec 0002 follow up mentions). Invoices are seed only until then.
- [ ] Update scope rows 7 to 11 with sub tasks from this spec.
- [ ] Stripe Checkout `adaptive pricing` and tax are left off. Revisit if a price in another currency is ever shown.

## Rationale

The full reasoning is in [rationale.md](rationale.md).
