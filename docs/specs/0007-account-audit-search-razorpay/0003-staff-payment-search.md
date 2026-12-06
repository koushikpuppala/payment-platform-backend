# 0003. Staff payment search and failure review (scope row 14)

## Summary

Staff find payments in their own branches by customer, invoice, status or provider reference, and open a payment to see its attempts, its failures and the provider events that touched it. The list and review APIs also work for admin (every branch) and for customers (their own payments), but this row builds screens for staff only. Admin screens come in row 22, and customers keep using the payment status page. There is a list API with filters, a review API for one payment, and two thin screens.

## Requirements

**User stories**:
- As staff, I want to find a customer's payment quickly by who paid, which invoice or the provider's reference.
- As staff, I want to see why a payment failed and what the provider told us.
- As staff, I want to see only my branches, and never learn that another branch's payment exists.

**Acceptance criteria**:
- **AC-1**: `GET /api/v1/payments` (permission `payments.read`) returns a page of payments within the caller's scope (`AccessScopeService.paymentWhere`): customer their own, staff their branches, admin all. A staff user with no branch gets an empty list. Each row has the payment id, status, amount, created time, the invoice (id and number), the customer name, the branch code, the number of attempts and the newest attempt's status, gateway and `failureCode`.
- **AC-2**: The list filters are `status` (one value, upper case as the API sends it), `invoiceNumber` (case insensitive, exact), `providerReference` (exact, matches any attempt of the payment, and the match scans attempts because the unique index leads with the gateway), `customer` (case insensitive contains on the customer name or the user's email, at least 2 characters), `hasFailedAttempt` (only `true` is accepted and means at least one attempt with status `failed`, whatever the payment status is now; `false` answers 400), and `from` and `to` on the payment's created time (inclusive from, exclusive to). Filters combine with AND and never widen the scope. A filter value that matches nothing returns an empty page, not an error.
- **AC-3**: Paging and sort follow the list rules in spec 0003: `page`, `limit` (above 100 is 400), `sort` from `createdAt`, `-createdAt`, `status`, `-status` (default `-createdAt`), with `id` as the tie breaker. `status` orders by the database enum order (pending, paid, failed, cancelled), not alphabetically, and the API documents that.
- **AC-4**: `GET /api/v1/payments/:id/review` (permission `payments.reconcile`, held by staff and admin) returns, for a payment in scope, the payment (status, amount, collected and excess amounts, the succeeded refunds total, created time), the invoice (id, number, status, outstanding from `outstandingMinor`), the customer name and branch code, every attempt in order (number, gateway, status, provider reference, failure code, failure message, started and completed times) and the provider events matched to the payment (type, outcome, processing error, `flagged`, received and processed times). The refunds total is the sum of `succeeded` refunds only (not `refunded_minor`, which also counts pending ones), so it is 0 until row 21. A payment outside the scope or a missing id answers `404`. A customer answers 403.
- **AC-5**: Each event carries `flagged: true` when its outcome is `failed` (for example `amount_mismatch`). Flagged events come first, each group ordered by `received_at` ascending. An `unmatched` event has no payment by definition, so it never appears in a payment review. Those events stay in `payment_events` for an admin screen in row 22 (spec 0006 child 0003 follow up).
- **AC-6**: No response carries a raw event payload, a provider key, a webhook secret, or card data. The review shows event type and outcome only.
- **AC-7**: Frontend: `/staff/payments` replaces the stand in with a filter form (a plain GET form that writes the filters into the address, so it works without JavaScript) and a table; `/staff/payments/[id]` shows the review. Both call `requireUser({ roles: ['staff'] })`. An out of scope id shows the same not found page as a missing one. Failed attempts show their failure code in words and also by icon, never by colour alone, from one table: `timeout` is "The provider did not answer in time", `provider_error` is "The provider refused the request", `payment_failed` is "The payment was declined or failed", `expired` is "The payment page expired", and the event processing error `amount_mismatch` is "The amount did not match, no money was applied". An unknown code shows as itself. `/admin/payments` is left to row 22.
- **AC-8**: Tests prove each filter, the combination of filters, the scope (a staff user of branch A never sees branch B in the list, the review or a filter match), the empty branch case, the paging and sort rules, the 403 for a customer on the review, and the leak rule of AC-6.

## Decision

**Chosen option**: Option 1, a filtered list plus a review detail, both read only, on top of the existing scope service.

**Implementation skills**: `prisma-client-api` (`prisma/skills`, `.claude/skills/prisma-client-api/`) · `openapi-swagger-nestjs` (`davidcastagnetoa/skills`, `.claude/skills/openapi-swagger-nestjs/`) · `table-features` (`tanstack/table`, `.claude/skills/table-features/`, frontend list)

Rejected: list only (failures would be visible but not explainable without the API); a free text search box over everything (slow without a search index, and vague to test).

## Feature design

**Data model sketch**: no change. The `providerReference` filter has no gateway value to lead the unique `(gateway, provider_reference)` index, so it scans attempts, and the customer text filter scans customers. Both are accepted at this scale (see Follow-up).

**State transitions**: none. Read only.

**API surface**:

| Endpoint | Method | Key inputs | Key outputs | Auth | Key errors |
| --- | --- | --- | --- | --- | --- |
| `/api/v1/payments` | GET | `page`, `limit`, `sort`, the filters above | page of payment rows | `payments.read` | 400, 403 |
| `/api/v1/payments/:id/review` | GET | `id` uuid | payment, invoice, customer, attempts, events | `payments.reconcile` | 400, 403, 404 |

**Value sourcing**:

| Action | Value produced or displayed | Source |
| --- | --- | --- |
| List | which rows | `AccessScopeService.paymentWhere(auth)` AND the filters |
| List | customer name | `customers.name` of the payment's customer |
| List | branch code | `branches.code` of the payment's branch |
| List | attempt count and newest attempt | the payment's `payment_attempts`, highest `attempt_number` |
| Filter | `invoiceNumber` | `invoices.number`, compared case insensitively |
| Filter | `providerReference` | `payment_attempts.provider_reference` of any attempt |
| Filter | `hasFailedAttempt` | any attempt with `status = failed` |
| Review | events of the payment | `payment_events.payment_id` equals the payment, `failed` outcomes first |
| Review | amounts | the payment row's `amount_minor`, `collected_minor`, `excess_minor` and the sum of its `succeeded` refunds, through `toMoney` |
| Review | invoice outstanding | `outstandingMinor(invoice)` from `invoice.mapper.ts` |
| Review | `flagged` | the event outcome is `failed` |
| Frontend | the filters | the address bar, parsed by `parseListQuery` |

**Key invariants**: scope is applied first and filters can only narrow it; out of scope answers 404 like a missing id; nothing in the answers is a secret or a raw payload.

**Security model**: `payments.read` for the list, `payments.reconcile` for the review (staff and admin). Row scope as in spec 0006. Payment data scope: amounts and provider references only, no card data. The staff screens never cache a payment read (spec 0001 rule 14).

**Configuration required**: none.

**Critical test scenarios**:
- Happy path: staff in branch A filters by status and by provider reference and finds the payment, verifies **AC-1**, **AC-2**
- Scope: branch B's payments never appear in the list, the review, or a filter match, verifies **AC-1**, **AC-4**
- Failure review: a payment with a failed attempt and a `failed` event shows both in the review, verifies **AC-4**, **AC-5**
- Filters combine: customer plus status plus date range, verifies **AC-2**
- Paging and sort: limit 101 is 400, the default sort, the tie breaker, verifies **AC-3**
- Auth: customer gets 403 on the review and sees only their own rows in the list, verifies **AC-4**
- Leak: no response contains `payload`, a key or a secret, verifies **AC-6**
- Frontend: the form writes the address, the table rows, the review page, not found, no JavaScript path, axe, verifies **AC-7**

## Build plan

1. Backend: list query DTO, `PaymentSearchService.list` and `GET /payments` with the filters and scope, satisfies **AC-1** to **AC-3**
2. Backend: `PaymentReviewService` and `GET /payments/:id/review`, satisfies **AC-4** to **AC-6**
3. Backend: API tests for every scenario above and `openapi.json`, satisfies **AC-1** to **AC-6**, **AC-8**
4. Frontend: `pnpm api:sync` and `pnpm api:generate`, the `getPayments` and `getPaymentReview` loaders, satisfies **AC-7**
5. Frontend: `/staff/payments` list with the filter form, satisfies **AC-7**
6. Frontend: `/staff/payments/[id]` review page, tests and axe, satisfies **AC-7**, **AC-8**

## Consequences

**Positive**: staff can answer "what happened to this payment" without database access; the same list also works for admin and customers within their scope.

**Negative / tradeoffs**: the customer text filter is not indexed; an `unmatched` provider event is linked to no payment, so it stays invisible to staff until row 22.

**Neutral**: no schema change.

## Follow-up

- [ ] A trigram index on customer name and email, and an index on `payment_attempts(provider_reference)`, if the filters get slow.
- [ ] An admin screen of all unmatched and failed events (row 22).
- [ ] `/admin/payments` over the same list API (row 22).
