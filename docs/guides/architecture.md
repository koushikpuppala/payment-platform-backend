# Architecture

The platform is two repositories. `payment-platform-backend` is one NestJS API (a modular monolith) that owns sign in, permissions, invoices, payments, gateway routing, webhooks, refunds and the audit trail. `payment-platform-frontend` is a Next.js site whose server is the only client of that API. The browser talks to Next only, and Next talks to the API with a service key plus the signed in user's bearer token. All diagrams below are Mermaid, so they can be edited as text.

## System

```mermaid
flowchart LR
  Browser[Browser] -->|HTML, forms, cookies| Next[Next.js server<br/>payment-platform-frontend]
  Next -->|x-api-key + bearer| API[NestJS API<br/>payment-platform-backend]
  API --> PG[(PostgreSQL 17)]
  API --> Redis[(Redis cache)]
  API -->|hosted checkout, refunds, status| Stripe[Stripe]
  API -->|payment links, refunds, status| Razorpay[Razorpay]
  API -->|payment links, refunds, status| Cashfree[Cashfree]
  Stripe -->|signed webhook| API
  Razorpay -->|signed webhook| API
  Cashfree -->|signed webhook| API
  API -->|SMTP| Mail[Mailpit or SES]
  API --- Worker[Outbox worker<br/>same process]
  Worker --> PG
```

Card and bank details never reach either repository: every gateway shows its own hosted page, so the compliance scope stays small.

## Modules of the API

| Module | Owns |
| --- | --- |
| `auth`, `common/auth` | register, sign in, refresh, sign out, password recovery, email verification, lock, access scope |
| `invoices`, `payments` | invoice reads, create payment, webhook processing, search and review, reconcile |
| `gateways` | the adapter seam (Stripe, Razorpay, Cashfree), routing, health, the admin settings API |
| `webhooks` | the three public, signature checked routes |
| `refunds`, `outbox` | refunds, the outbox table, the worker and the requeue route |
| `branches`, `users`, `admin` | branches, staff and admin accounts, the dashboard numbers |
| `auditLog` | the only writer of `audit_logs` |

## One payment, end to end

```mermaid
sequenceDiagram
  autonumber
  participant C as Customer browser
  participant N as Next server
  participant A as API
  participant D as PostgreSQL
  participant G as Gateway
  C->>N: Pay now (hidden invoice id and idempotency key)
  N->>A: POST /payments (bearer, key)
  A->>D: one transaction: lock invoice, create payment and attempt, routing snapshot, audit
  A->>G: create hosted page (timeout bound, no transaction open)
  G-->>A: page address and reference
  A->>D: save the reference, attempt pending, audit
  A-->>N: payment id and checkout address
  N-->>C: redirect to the gateway page
  C->>G: pays on the gateway page
  G->>A: signed webhook
  A->>A: verify the signature on the exact bytes
  A->>D: one transaction: store event, lock in order, mark paid, allocate, audit
  C->>N: status page, refreshed every 2 seconds
  N->>A: GET /payments/:id
  A-->>N: PAID, only from the verified event
```

Three rules hold the flow together. The amount is never taken from the browser: it is the invoice's outstanding balance, read under a row lock. The redirect back from the gateway proves nothing: the status page shows only what a verified webhook (or a reconcile) recorded. And no network call ever happens inside a database transaction.

## Data model

```mermaid
erDiagram
  USER ||--o| CUSTOMER : has
  ROLE ||--o{ USER : grants
  ROLE ||--o{ ROLE_PERMISSION : holds
  PERMISSION ||--o{ ROLE_PERMISSION : in
  USER ||--o{ USER_BRANCH : works_in
  BRANCH ||--o{ USER_BRANCH : staffed_by
  USER ||--o{ SESSION : signs_in
  USER ||--o{ USER_TOKEN : receives
  CUSTOMER ||--o{ INVOICE : owes
  BRANCH ||--o{ INVOICE : issues
  INVOICE ||--o{ INVOICE_ITEM : lists
  INVOICE ||--o{ PAYMENT : paid_by
  PAYMENT ||--o{ PAYMENT_ATTEMPT : tries
  PAYMENT ||--o{ PAYMENT_EVENT : hears
  PAYMENT_ATTEMPT ||--o{ PAYMENT_EVENT : matches
  PAYMENT ||--o{ ALLOCATION : allocates
  INVOICE ||--o{ ALLOCATION : receives
  PAYMENT_ATTEMPT ||--o{ REFUND : refunded_by
  ALLOCATION ||--o{ REFUND : reversed_by
  REFUND ||--o| CREDIT_NOTE : issues
  USER ||--o{ IDEMPOTENCY_KEY : owns
  GATEWAY_CONFIG ||--|| GATEWAY_HEALTH : watched_by
```

Standalone tables: `audit_logs` (every change), `outbox_events` (background jobs), `gateway_configs` and `gateway_health` (one row per gateway). Money is always a `bigint` in minor units (paise, cents) next to a currency. The database refuses the mistakes that matter with money (over allocation, two live payments for one invoice, a duplicate webhook, a payment that does not match its invoice), so a service bug shows up as a database error. Details are in `prisma/AGENTS.md`.

## Transaction and locking decisions

- **Lock order.** Every money transaction locks with `SELECT ... FOR NO KEY UPDATE` in the order invoice, payment, allocation, attempt, refund. Two writers queue instead of deadlocking.
- **Three step create.** Payment creation commits the payment and attempt first, calls the gateway second, and saves the answer in a third transaction. A slow gateway never holds a lock.
- **Store and process together.** A webhook inserts its event row and applies it in one transaction. If processing throws, the row rolls back, the route answers 500, and the gateway's retry processes it normally.
- **Idempotency.** Payment and refund creation use an `Idempotency-Key` header and a unique `(user, scope, key)` row. The same key and body returns the same result, a different body is refused.
- **Counters.** Stored totals (allocated, credited, collected, refunded, excess) change only inside the lock order, and a test recomputes each from its source rows.
- **Reserve then confirm.** A refund reserves the money at creation so parallel refunds cannot exceed the cap. Only a verified provider event or the provider's own answer settles it.
- **Outbox.** Work after a commit is written as a row in the same transaction and run later by a worker that claims rows with `SKIP LOCKED` and a lease.
