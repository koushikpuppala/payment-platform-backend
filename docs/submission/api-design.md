# API design

The REST API for the whole scenario: customers, services, installation jobs, payments and support. Routes marked **built** exist in this repository and are in the generated [openapi.json](../../openapi.json). Routes marked **designed** follow the same conventions and are not coded yet. The design text and examples are written so a frontend or mobile developer can build against them.

Base path `/api/v1`. JSON only. The browser never calls the API directly: the web server does, with a service key and the user's bearer token.

## Conventions (all built, shared by every route)

**Headers.** `x-api-key` (service credential of the web server), `Authorization: Bearer <access token>`, `Content-Type: application/json`. Writes that must not run twice take `Idempotency-Key: <8 to 64 letters, digits, `_` or `-`>`. Every response carries `x-request-id`.

**Success envelope.**

```json
{
  "message": "Payment started.",
  "statusCode": 201,
  "timestamp": "2026-12-06T10:00:00.000Z",
  "endpoint": "POST /api/v1/payments",
  "requestId": "Xk2p9f0aLq",
  "result": { }
}
```

**Money** is always `{ "amount": 79900, "currency": "INR" }`: a whole number of minor units (paise or cents), never a decimal. **Ids** are UUID strings. **Timestamps** are ISO 8601 UTC with `Z`.

**List envelope.** Lists add `pagination`. `page` (default 1) and `limit` (default 20, **maximum 100**, a larger value is refused with 400, never silently cut). `sort` takes one allowed field, a leading `-` means descending, and `id` is always the tie breaker so pages never repeat or skip a row. `from` is inclusive and `to` is exclusive.

```json
{
  "message": "Customers fetched successfully.",
  "statusCode": 200,
  "result": [ { "id": "0192f4b8-2a31-7c4e-8d55-6f1f1b0a7c10", "name": "Asha Rao" } ],
  "pagination": { "page": 1, "limit": 20, "total": 42, "totalPages": 3 }
}
```

**Error shape.** One shape, a stable `code` clients switch on (keep a default branch, new codes are added), a safe `message`, a `requestId`, and `errors` only for validation failures.

```json
{
  "error": true,
  "code": "VALIDATION_FAILED",
  "message": "The request is not valid.",
  "errors": [ { "field": "phone", "message": "must match +91 followed by 10 digits" } ],
  "requestId": "Xk2p9f0aLq"
}
```

| Status | Meaning in this API |
| --- | --- |
| 200, 201 | Done. `201` when a row was created. A repeated idempotent request answers `200` or `201` with the **same** body as the first. |
| 400 | Bad input (`VALIDATION_FAILED`, `IDEMPOTENCY_KEY_REQUIRED`, `IDEMPOTENCY_KEY_INVALID`, `WEBHOOK_SIGNATURE_INVALID`). |
| 401 | No or expired sign in (`UNAUTHORIZED`, `INVALID_CREDENTIALS`, `INVALID_REFRESH_TOKEN`). |
| 403 | Signed in but not allowed to do this at all (`FORBIDDEN`, `ACCOUNT_SUSPENDED`). |
| 404 | Not found **or outside your branch**. The two look the same on purpose. |
| 409 | The state does not allow it right now (`CONFLICT`, `IDEMPOTENCY_KEY_IN_FLIGHT`, `INVOICE_NOT_PAYABLE`, and in the design `ACTIVATION_NOT_READY`, `JOB_CHANGED`, `JOB_ALREADY_COMPLETED`, `VERSION_CONFLICT`). |
| 413, 415 | Body too large, or not JSON. |
| 422 | Valid shape, refused by a rule (`UNPROCESSABLE`, `IDEMPOTENCY_KEY_REUSED`, `REFUND_EXCEEDS_REFUNDABLE`). |
| 429 | Rate limited (`RATE_LIMITED`), with `retry-after`. |
| 502, 503, 504 | A provider failed, is not available, or timed out. The attempt is recorded and a retry is safe. |

**Optimistic concurrency (designed).** Rows an office user and an engineer can both change (`service`, `installation job`) carry a `version`. A change sends the version it saw. A stale version answers `409 VERSION_CONFLICT` with the current row, and the client decides. This is what stops one person silently overwriting another.

---

## Customers (designed)

Permission `customers.create`, `customers.read`, `customers.update`. Branch scope applies to every route: office users and branch managers see their branches, an engineer sees nothing here, a customer sees their own record, admin sees all.

### `POST /customers`

Creates a customer in a branch. `branchId` is optional for a user with one branch and must be one of the caller's branches otherwise (`404 BRANCH_NOT_FOUND` if not).

```http
POST /api/v1/customers
Idempotency-Key: cust-2026-0001
```
```json
{
  "branchId": "0192f4b8-2a31-7c4e-8d55-6f1f1b0a7c01",
  "name": "Asha Rao",
  "email": "asha@example.com",
  "phone": "+919876543210",
  "address": { "label": "Home", "line1": "12 Lake Road", "city": "Pune", "postalCode": "411001" }
}
```

| Validation | Rule |
| --- | --- |
| `name` | 2 to 120 characters, trimmed |
| `email` | valid address, at most 254 characters, optional |
| `phone` | E.164 (`+` and 8 to 15 digits) |
| `address` | optional here, each field length limited, `postalCode` matches the country's pattern |

`201` returns the customer, with the first address when given. `400` for validation, `409 CONFLICT` if the same phone already exists in the branch (a business decision, see the README, open questions), `404 BRANCH_NOT_FOUND`.

### `GET /customers`

Query: `page`, `limit`, `sort` (`name`, `-createdAt`), `q` (name, phone or email contains, at least 2 characters), `status`. Always scoped to the caller's branches.

### `GET /customers/{id}`  ·  `PATCH /customers/{id}`

`404` when the id is outside the caller's scope. `PATCH` takes `version` and answers `409 VERSION_CONFLICT` if stale.

### `POST /customers/{id}/addresses`  ·  `PATCH /customers/{id}/addresses/{addressId}`

A customer has any number of addresses. Editing an address text changes the place for every service at it, so the response lists `affectedServiceIds`. To move **one** service, change that service's `addressId` instead (below).

---

## Services (designed)

A service is one subscription at one address. Permissions `services.create`, `services.read`, `services.activate`, `services.override_activation`, `services.change_terms`.

### `POST /customers/{id}/services`

Sells a plan. One transaction creates the service (`pending_installation`), copies the plan version's terms, creates the installation job and the first invoice. `Idempotency-Key` is required, so a retry after a timeout returns the first result.

```json
{ "addressId": "0192f4b8-…", "planVersionId": "0192f4b8-…" }
```
```json
{
  "message": "Service created.",
  "statusCode": 201,
  "result": {
    "id": "0192f4c1-…",
    "status": "pending_installation",
    "addressId": "0192f4b8-…",
    "terms": { "price": { "amount": 79900, "currency": "INR" }, "billingPeriod": "monthly", "benefits": { "mbps": 100 } },
    "installationJobId": "0192f4c2-…",
    "firstInvoiceId": "0192f4c3-…",
    "version": 1
  }
}
```

Errors: `404` (customer or address not in scope, or the address belongs to another customer), `422 UNPROCESSABLE` (the plan version is not currently open for sale), `400` validation, `409 IDEMPOTENCY_KEY_IN_FLIGHT`, `422 IDEMPOTENCY_KEY_REUSED`. The price is **never** taken from the request: it comes from the plan version row.

### `GET /services`  ·  `GET /services/{id}`

Query: `customerId`, `status`, `branchId` (admin only), `page`, `limit`, `sort`. The detail shows the sold terms, the current terms (sold terms plus any approved change that has started), both verification times and why the service is or is not active.

### `PATCH /services/{id}`

Only `addressId` (move this service). Needs `version`. Never touches another service of the customer.

### `POST /services/{id}/activate`

Runs the check inside a transaction that locks the service row. `200` with the service when it becomes `active` (or already was: repeating is safe). `409 ACTIVATION_NOT_READY` otherwise:

```json
{
  "error": true,
  "code": "ACTIVATION_NOT_READY",
  "message": "The service cannot be activated yet.",
  "missing": ["installation", "payment"],
  "requestId": "Xk2p9f0aLq"
}
```

There is no route that sets a status directly. The system also calls the same activation step by itself when a payment or an installation check lands.

### `POST /services/{id}/activation-override`

The approved exception. Needs `services.override_activation`.

```json
{
  "requestedById": "0192f4a0-…",
  "waives": ["payment"],
  "reason": "Partner site, invoiced monthly under contract 4471"
}
```

`201` activates the service and records who asked and who approved. `422` if `requestedById` is the caller, `waives` is empty or unknown, or `reason` is under 10 characters. `409` if the service is already overridden or in a final state. Audited.

### `POST /services/{id}/terms-changes`

The only way an existing service's price or benefits change. Needs `services.change_terms`, a requester who is not the approver, an effective date, a reason and a new price or new benefits. `201` returns the change. The sold terms are never edited: `GET /services/{id}` shows the sold terms and the current terms side by side.

---

## Installation jobs (designed, Option B)

Permissions `jobs.read`, `jobs.assign`, `jobs.update`, `jobs.complete`, `jobs.resolve`. An engineer sees only jobs assigned to them, in branches they belong to.

### `GET /installation-jobs`

Query: `status`, `engineerId`, `date` (the scheduled day), `branchId` (admin), `needsReview=true`, `page`, `limit`, `sort`. An engineer's call always adds `engineerId = me`. The field app caches the day's jobs, each with its `version`.

### `POST /installation-jobs/{id}/assign`  ·  `PATCH /installation-jobs/{id}`  ·  `POST /installation-jobs/{id}/cancel`

Each takes the `version` the caller saw, bumps it, and answers `409 VERSION_CONFLICT` if stale. Cancel needs a `reason`. Every change is audited. Because every office change bumps the version, an engineer's offline completion made against the old version is always detected.

### `POST /uploads`

Asks for a signed upload URL for one evidence file: `{ "jobId", "kind": "photo|signature|speed_test", "contentType", "sizeBytes", "sha256" }`. Allowed types are images and the size limit is 10 MB. Returns `{ "uploadUrl", "storageKey", "expiresAt" }`. The file goes straight to private storage, never through the API. Uploads can be repeated: the key is derived from the hash.

### `POST /installation-jobs/{id}/submissions`

The completion. Safe to repeat, safe to send late.

```json
{
  "clientSubmissionId": "5f2f6c0e-0d6c-4c0a-9a9e-2c6b1b6a9f10",
  "baseVersion": 3,
  "completedOnDeviceAt": "2026-12-06T08:42:10Z",
  "devices": [ { "sku": "ONT-1", "serialNumber": "SN-0001" } ],
  "materials": [ { "sku": "CABLE-CAT6", "quantity": 30 } ],
  "evidence": [ { "kind": "photo", "storageKey": "jobs/0192…/a1.jpg", "sha256": "…" } ],
  "notes": "Router placed in living room"
}
```

| Case | Status | Result |
| --- | --- | --- |
| New submission, job open at `baseVersion` | `201` | `{ "status": "accepted", "jobStatus": "completed", "serviceStatus": "ready_to_activate" }` |
| Same `clientSubmissionId` again | `200` | The stored answer. Nothing changes. |
| Job cancelled, reassigned or edited since `baseVersion` | `409 JOB_CHANGED` | `{ "submissionId", "status": "needs_review", "reason", "currentJob": { … } }`. The submission and evidence are kept. |
| Job already completed by another accepted submission | `409 JOB_ALREADY_COMPLETED` | Kept as `needs_review`. |
| Device serial number already installed elsewhere | `409 CONFLICT` | Nothing recorded for that device. |
| Evidence key unknown, hash mismatch or file too large | `422` | Nothing recorded. |
| Caller is not the assigned engineer, or the job is in another branch | `404` | |

An optional `POST /sync/submissions` takes a list of submissions and answers a result per item (`200`), so a phone that was offline for a day sends one request and each item succeeds or fails on its own.

### `POST /installation-jobs/{id}/submissions/{submissionId}/resolve`

Office decision on a held submission: `{ "decision": "accept" | "reject", "note": "…" }`. `accept` is allowed only if the job is still completable and the service is not cancelled, otherwise `409`. Audited, and an accepted resolution runs the same service check as a normal completion.

---

## Payments (built)

Permissions `payments.create`, `payments.read`, `payments.reconcile`, `refunds.create`. A customer can pay only their own invoices, staff can read payments in their branches, admin can read all.

### `POST /payments`

Starts a payment for the full outstanding balance of an invoice. `Idempotency-Key` is required.

```http
POST /api/v1/payments
Idempotency-Key: pay-0192f4d0-attempt-1
```
```json
{ "invoiceId": "0192f4b8-2a31-7c4e-8d55-6f1f1b0a7c10" }
```
```json
{
  "message": "Payment started.",
  "statusCode": 201,
  "result": {
    "paymentId": "0192f4b8-2a31-7c4e-8d55-6f1f1b0a7c11",
    "status": "PENDING",
    "amount": { "amount": 79900, "currency": "INR" },
    "checkoutUrl": "https://checkout.stripe.com/c/pay/cs_test_123"
  }
}
```

The amount is read from the invoice under a row lock, never from the request. The gateway is chosen by the server from the invoice's currency. Errors: `400 IDEMPOTENCY_KEY_REQUIRED`, `404` (not your invoice), `409 INVOICE_NOT_PAYABLE` (already paid or void), `422 IDEMPOTENCY_KEY_REUSED`, `409 IDEMPOTENCY_KEY_IN_FLIGHT`, `502 GATEWAY_ERROR`, `503 SERVICE_UNAVAILABLE`, `504 GATEWAY_TIMEOUT`.

### `GET /payments`  ·  `GET /payments/{id}`

List filters: `status`, `invoiceNumber`, `providerReference`, `customer`, `gateway` and `branch` (admin only), `hasFailedAttempt`, `from`, `to`, with `page`, `limit`, `sort`. The detail shows the status, the allocation and the excess. The status comes only from the verified callback or a reconcile, never from the browser redirect.

### `POST /webhooks/{stripe|razorpay|cashfree}`  (public, signature checked)

No key and no bearer. The signature is verified on the exact bytes received. A bad or missing signature answers `400 WEBHOOK_SIGNATURE_INVALID` and stores nothing. A verified event is stored once (`(gateway, provider event id)` is unique) and applied in the same transaction, and a repeat answers `200` without applying anything again. Amount and currency must match the attempt or the event is stored as `failed` and no money moves. An unknown payment is stored as `unmatched`. A late success recovers a failed payment. A second success for a paid payment is kept as excess.

### `POST /payments/{id}/reconcile`  ·  `GET /payments/{id}/review`  ·  `POST /refunds`  ·  `GET /refunds`

Reconcile asks the provider what happened and settles the payment through the same code a callback uses (so a lost callback is recovered). Refunds need `refunds.create`, an `Idempotency-Key`, and an amount not above what is still refundable (`422 REFUND_EXCEEDS_REFUNDABLE`). Refunds reserve the money at creation so two parallel refunds cannot exceed the cap.

---

## Support (designed)

Permissions `tickets.create`, `tickets.read`, `tickets.update`.

| Route | Purpose | Notes |
| --- | --- | --- |
| `POST /support-tickets` | Raise a ticket: `{ "serviceId"?, "subject", "body", "priority"? }` | A customer can attach only their own service. `subject` 3 to 200 characters, `body` up to 5,000. `201`. |
| `GET /support-tickets` | List | Filters `status`, `priority`, `serviceId`, `assignedTo`, `page`, `limit`, `sort`. Customers see their own, staff their branches. |
| `GET /support-tickets/{id}` | One ticket | `404` outside scope. |
| `PATCH /support-tickets/{id}` | Status, priority, assignee | Needs `version`. Staff only. |

---

## Built routes (full list)

Auth, branches, users, invoices, payments, refunds, gateways, the outbox, the admin overview and the audit log are all built. The exact list, with the permission each needs, is in [../guides/routes-and-roles.md](../guides/routes-and-roles.md), and the generated contract (every request and response schema, every error code) is [openapi.json](../../openapi.json), served at `/api/docs` outside production.
