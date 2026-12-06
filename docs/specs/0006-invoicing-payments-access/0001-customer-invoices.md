# 0001. Customer invoices (scope row 7)

## Summary

A signed in customer can list their own invoices and open one to see its items and what is still owed. Invoices come from seed data only, since no row asks for creating them. Another customer's invoice id answers "not found", the same as an id that does not exist.

## Requirements

**User stories**:
- As a customer, I want to see my invoices so that I know what I owe.
- As a customer, I want to open an invoice so that I can see its items, amounts and due date.
- As a developer, I want realistic seeded invoices for two customers and two branches so that ownership and branch tests have real data.

**Acceptance criteria**:
- **AC-1**: `GET /api/v1/invoices` returns only the caller's own invoices, paginated (`page`, `limit` up to 100), newest `issued_at` first by default, with an optional `status` filter (`open`, `paid`, `void`, `credited`) and `sort` over `issued_at`, `due_at` and `number` (not `total`, because INR paise and USD cents are not comparable) (a leading `-` descends, `id` is the tie breaker).
- **AC-2**: `GET /api/v1/invoices/:id` returns the invoice with its items, its service reference (code and label, or null), and the money fields as `{ amount, currency }`: total, allocated, credited and outstanding. An id that belongs to another customer, or does not exist, answers `404 NOT_FOUND` with the same body.
- **AC-3**: Outstanding is `total - allocated - credited`, computed when read and never stored or sent as a raw number. A paid, void or credited invoice shows outstanding 0.
- **AC-4**: A staff or admin token on these two routes answers `403 FORBIDDEN` in this row (the stand in `@RequireRole('customer')`, replaced by child 0004). No token answers 401.
- **AC-5**: `pnpm db:seed` with `SEED_DEMO_DATA=true` and `SEED_DEMO_PASSWORD` set creates, idempotently (running twice changes nothing), two branches (`MAIN`, `NORTH`), two demo customers with users (`asha@example.test`, `ben@example.test`), one staff user (`staff@example.test`, branch `MAIN`) and one admin (`admin@example.test`), and at least these invoices: an open INR invoice with two items, an open USD invoice, a fully paid invoice, and a void one, split across both customers and both branches. The paid invoice has a consistent set behind it: a `paid` payment (collected equal to the total, excess 0), its attempt 1 (`succeeded`, gateway `stripe`, `provider_reference` null, `routing_snapshot` `{ gateway: 'stripe', reason: 'seed' }`) and one allocation, so `assertCountersConsistent` passes. It refuses to run demo data with `NODE_ENV=production`.
- **AC-9**: When `SEED_ADMIN_EMAIL` and `SEED_ADMIN_PASSWORD` are both set, the seed creates one admin user idempotently (also in production, with demo data off), hashed with Argon2id and never logged, so a real database has a first admin. A password that breaks the register rules stops the seed with a clear message.
- **AC-6**: The OpenAPI document lists both routes with `@ApiPaginatedEnvelope` and `@ApiEnvelope`, and `pnpm openapi:generate` is committed.
- **AC-7**: Frontend `/invoices` shows the caller's invoices in the shared `DataTable` (number, issued, due, total, status, with sort on number, issued and due, and a status filter in the address bar through `parseListQuery`), an empty state when there are none, and the retry state when the backend cannot be reached. Frontend `/invoices/[id]` shows the detail and a not found page for a 404.
- **AC-8**: Both frontend pages call `requireUser()` first, so the existing scan test covers them, and a `/invoices/[id]` with another customer's id renders the not found page and no data.

## Decision

**Chosen option**: Option 1, seed only, read only routes, scope by the caller's customer.

**Implementation skills**: `prisma-client-api` (`prisma/skills`, `.claude/skills/prisma-client-api/`) · `openapi-swagger-nestjs` (`davidcastagnetoa/skills`, `.claude/skills/openapi-swagger-nestjs/`)

Rejected: an admin create invoice API now (widens the row, no row asks for it, and brings idempotency and audit rules for a write nobody calls yet).

## Feature design

**Data model sketch**: no change. Uses `invoices`, `invoice_items`, `service_references`, `customers`, `branches` from spec 0002.

**API surface**:

| Endpoint | Method | Key inputs | Key outputs | Auth | Key errors |
| --- | --- | --- | --- | --- | --- |
| `/api/v1/invoices` | GET | `page`, `limit`, `sort`, `status` (all optional) | page of invoice summaries (id, number, issuedAt, dueAt, status, total, outstanding, currency) | bearer, customer | 401, 403, 400 |
| `/api/v1/invoices/:id` | GET | `id` uuid in the path | invoice with items, serviceReference, money fields | bearer, customer | 401, 403, 404, 400 |

**Value sourcing**:

| Action | Value produced or displayed | Source |
| --- | --- | --- |
| List and detail | which invoices are visible | `invoices.customer_id` equal to the customer found by `customers.user_id = req.auth.userId` |
| List and detail | money `{ amount, currency }` | `toMoney(minor, currency)` from `total_minor`, `allocated_minor`, `credited_minor` and `invoices.currency` |
| Detail | outstanding | derived: `total_minor - allocated_minor - credited_minor` |
| Detail | item currency | inherited from the invoice row (items have no currency column) |
| List | default order | `issued_at` descending, then `id` (spec 0003 `toOrderBy`) |
| Frontend | the invoice shown on `/invoices/[id]` | the path segment, passed to the backend, never trusted for scope |
| Seed | demo user passwords | `SEED_DEMO_PASSWORD`, hashed with the existing Argon2id service |
| Seed | demo invoice numbers, emails, branch codes | fixed literals: `INV-2026-0001` onward, the emails and codes in AC-5 (no generator in this row) |
| Seed | first admin | `SEED_ADMIN_EMAIL` and `SEED_ADMIN_PASSWORD` |

**Key invariants**: a customer never receives a row whose `customer_id` is not theirs; money leaves only through `toMoney()`; the seed never runs demo data in production.

**Security model**: bearer plus service key. Scope is the customer rule in the umbrella. A user with no `customers` row (staff, admin) never reaches the query because of AC-4. No compliance scope beyond the platform's payment data handling (no card data exists here).

**Configuration required**: `SEED_DEMO_DATA`, `SEED_DEMO_PASSWORD`, `SEED_ADMIN_EMAIL`, `SEED_ADMIN_PASSWORD` (see the umbrella).

**Critical test scenarios**:
- Happy path: seeded customer lists their invoices and opens one, verifies **AC-1**, **AC-2**, **AC-3**
- Failure case: the other customer's invoice id and a random uuid give identical 404 bodies, verifies **AC-2**, **AC-8**
- Auth/permission: staff and admin get 403, no token 401, verifies **AC-4**
- Seed: run twice, counters pass `assertCountersConsistent`, production refuses demo data, the bootstrap admin is created once, verifies **AC-5**, **AC-9**
- Frontend: empty, error and not found states render, verifies **AC-7**, **AC-8**

## Build plan

- [x] 1. Backend: demo seed in `src/seed.ts` (branches, customers, users, staff, admin, invoices, items, the paid invoice's payment, attempt and allocation) behind `SEED_DEMO_DATA`, plus the `SEED_ADMIN_EMAIL` bootstrap, with the production refusal for demo data and a test that runs it twice and calls `assertCountersConsistent`, satisfies **AC-5**, **AC-9**
- [x] 2. Backend: `invoices` module (controller, service, mapper, DTOs, module imported in `app.module.ts`) with list and detail, the customer scope, `toMoney`, `toOrderBy`, `@RequireRole('customer')`, satisfies **AC-1**, **AC-2**, **AC-3**, **AC-4**
- [x] 3. Backend: API tests for list, filter, sort, pagination, detail, cross customer 404 equality, role 403, and regenerate `openapi.json`, satisfies **AC-1** to **AC-4**, **AC-6**
- [x] 4. Frontend: `pnpm api:sync` and `pnpm api:generate`, typed `invoices` actions (loaders), satisfies **AC-7**
- [x] 5. Frontend: replace the `/invoices` placeholder with the list page and add `/invoices/[id]` (detail, not found, retry state), each starting with `requireUser()`, with tests and an axe check, satisfies **AC-7**, **AC-8**

## Consequences

**Positive**: a customer facing read path exists early; the seed gives every later row real data.

**Negative / tradeoffs**: no way to create an invoice outside the seed; the stand in role check must be replaced in row 10.

**Neutral**: no migration. Money formatting reuses the existing frontend money helper.

## Follow-up

- [ ] Invoice create API and number generator (see the umbrella follow up).
