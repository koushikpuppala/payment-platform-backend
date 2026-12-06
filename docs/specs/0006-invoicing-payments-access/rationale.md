# 0006. Rationale: invoices, Stripe payment, webhook allocation, permissions and staff

## Context

Scope rows 7 to 11 are the first real slice of the platform: a customer sees an invoice, pays it through Stripe, and the backend confirms the payment from a signed notice. Then the platform needs to decide who may see which records, and how staff accounts come to exist. Specs 0001 to 0003 already fix the stack, the 22 tables, money as integer minor units, idempotency by database key, the webhook rules and the API conventions, and row 6 delivers sign in. What was left open is the set of product rules between those pieces: how card details are collected, what a late or repeated Stripe notice does, how permissions are shaped, and how a first staff password is set.

The platform handles payments, so correctness of the money path comes first. Specs 0001 and 0002 put the hardest guarantees in the database (unique keys, CHECK constraints, composite keys), which lets these rows stay focused on ordering and rules.

Workspace: both repos, with the backend leading. Rows 7 to 9 touch both; row 10 touches both lightly; row 11 is API only.

## Options considered

### Option 1: Five separate specs, one per row

Each row gets its own top level spec, designed and built alone.

**Pros**:
- Each spec is small and ships on its own.

**Cons**:
- The rows share contracts (the scope rule, the permission matrix, error codes, config) and would repeat or contradict them.
- Five separate design conversations repeat the same context.

### Option 2: One umbrella with five ordered children (chosen)

One directory spec holds the shared contract and the build order, with a short child per row.

**Pros**:
- Shared rules live once in `index.md`.
- Children stay buildable on their own and ship in row order.

**Cons**:
- A larger spec set to review in one pass, and row 10 edits code that rows 7 and 8 wrote.

### Option 3: One flat spec for all five rows

Everything in a single file.

**Pros**:
- Fewest files.

**Cons**:
- Too long to scan, and it hides which acceptance criteria belong to which row.

### Stripe collection method

**Checkout Session on the hosted page (chosen).** Stripe hosts the card form. Pros: no card data on your pages or servers, least code, Stripe's own skill recommends it. Cons: the customer leaves your site, and the look is limited.

**PaymentIntent with the embedded Payment Element.** Pros: stays on your page. Cons: Stripe.js on the frontend, a bigger accessibility and security surface, more states to handle.

### Permissions

**Granular keys with a guard plus a scope service (chosen).** Pros: uses the permission tables from row 3, later rows add keys instead of role checks, and the permission (what) and the scope (which rows) stay separate. Cons: one extra query per request, and keys are seeded data.

**Role checks only.** Pros: simplest. Cons: the permission tables sit unused and reconcile and refund rows later get coarse.

### Late events

**Allocate up to the amount due and record the excess (chosen).** Pros: a customer who really paid is not left unpaid, and it never over allocates. Cons: a double payment is only detected and logged until refunds exist.

**Store and change nothing, flag for review.** Pros: safest for money. Cons: a real payment stays unpaid until someone acts.

## Rationale

The umbrella (Option 2) fits because rows 7 to 11 share a permission matrix, a scope rule, error codes and config. Writing them once removes contradictions, and the Tracer Bullet approach in the project's `AGENTS.md` wants a real payment working before access control is layered on, so the order is 7, 8, 9, then 10 and 11.

Hosted Checkout wins because the compliance scope and the amount of code both stay small, and the spec for row 8 says status must come only from the backend, which a hosted page makes easy: nothing about the result is trusted from the redirect. The full outstanding balance only keeps the one live payment rule and the allocation rule simple, and the amount can never be chosen by the browser.

Recording excess instead of freezing a late success follows the data model, which already has `excess_minor`, and keeps the customer experience correct. The remaining risk (a true double payment) is small, logged, and handled by the refund row.

The permission and scope split matters because a missing permission and an unreachable row are different failures: 403 says "you may not use this", 404 says "there is nothing here for you", which avoids leaking that another customer's invoice exists.

The engineer's choices matched every recommendation. No premise was challenged.

## References

**Project sources**:
- `AGENTS.md` build approach (Tracer Bullet) and the money and transaction rules.
- Specs 0001 (webhook and money rules), 0002 (tables, state machine, counters) and 0003 (API conventions).
- Installed skills: `stripe-best-practices`, `prisma-client-api`, `nestjs-production`, `openapi-swagger-nestjs`.

**Practices and standards**:
- Idempotency keys for money operations.
- Verify a webhook signature on the raw bytes before trusting it.
- Return not found instead of forbidden for rows a caller must not know exist.
- Fail closed: an unprotected route is a test failure.
