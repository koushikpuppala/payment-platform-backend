# 0007. Rationale: audit trail, account recovery, staff payment search and Razorpay

## Context

Scope rows 12 to 15 finish the second slice of the platform and start the third. Rows 6 to 11 gave customers sign in, invoices, a Stripe payment, a verified webhook, permissions and staff accounts. What is missing is the safety and operations layer around that: customers cannot recover an account, the audit table cannot record who signed in, staff cannot find a payment, and there is only one gateway.

Specs 0001 to 0006 already fix the stack (NestJS, Prisma, PostgreSQL, Next.js), the 22 tables, money as integer minor units, idempotency, the webhook processing, and the permission and scope rules. The tables for this slice already exist: `user_tokens`, the lock columns on `users`, `sessions` with revoke reasons, `payment_events`, and a Razorpay row in `gateway_configs`. So this slice adds rules, not tables, apart from one enum migration.

Workspace: both repos, the backend leading. Row 13 is backend only (types for the frontend), rows 12, 14 and 15 touch both.

## Options considered

### Option 1: Four separate specs, one per row

Each row gets its own top level spec.

**Pros**:
- Each spec is small and ships alone.

**Cons**:
- The rows share things: the audit actions that recovery writes, the gateway interface change that Razorpay needs, error codes and configuration. Separate specs would repeat or contradict them.
- Four design conversations repeat the same context.

### Option 2: One umbrella with four ordered children (chosen)

One directory spec holds the shared contract and the build order, with a short child per row.

**Pros**:
- Shared rules live once in `index.md`.
- The build order can differ from the row order where a dependency needs it (audit before recovery).

**Cons**:
- A larger set to review in one pass.

### Option 3: Build rows 12 to 15 straight from the scope text

Skip the specs and build from the scope rows.

**Pros**:
- Fastest start.

**Cons**:
- Row 13 is marked "needs a decision" and the other rows hide real choices (email delivery, token handling, the Razorpay flow). Those would be invented partway through a build.

## Rationale

Option 2, for the shared contract and the explicit build order. The detailed choices:

**Audit through the existing enum (row 13).** The template table and its one write call already give the property that matters most: a change and its audit row commit together. Adding enum values keeps one table, one read route, one permission and one timeline for an investigator. A generic `event` action would save a migration but lose typing and filtering. A second table would split the timeline. The cost is a migration that cannot be undone in PostgreSQL, which is acceptable for an append only list. Redaction in the writer is a safety net: a developer who passes a password key by mistake still stores nothing secret.

**Successes and lockouts, not every failure.** A table that records each wrong password lets an attacker fill it. Failures are already throttled and counted on the account, and the lock is the event worth recording.

**Single use hashed tokens, mail without waiting (row 12).** A token table is needed anyway to make a link single use and voidable, so signed links add nothing. The mail is sent without waiting for two reasons: a slow mail server must not slow the request, and a wait would show whether the address exists. The price is no retry until the outbox (row 18). A confirmation page with a button, not a link that acts on open, protects the token from mail scanners.

**Lock after 5 tries for 15 minutes, same 401.** The columns exist, the rule is easy to explain and to test, and keeping the generic answer leaks nothing. The accepted cost is that someone can lock a known email on purpose for 15 minutes. A per address limit alone would let a slow spread guess through.

**Verification as a flag.** A hard block would force every demo customer through the mail inbox before paying and would put the main demo path at risk for little gain. A banner keeps the prompt without the block.

**Review route on `payments.reconcile`, list on `payments.read` (row 14).** The list is the same data a customer or staff user could already see through the payment status route, narrowed by scope, so `payments.read` fits. The review adds provider references, failure messages and event outcomes, which are for staff and admin, so it uses the permission seeded for them in row 10.

**Payment Links for Razorpay (row 15).** They match the Stripe shape (create a hosted page, redirect, confirm by webhook), so the Pay button, the status page and the processing code do not change. The modal would add a script and a callback to verify. The lack of an idempotency header is handled by looking the link up by `reference_id` before creating one.

**One function for the gateway pick.** Row 17 owns real routing, so this row adds the smallest rule that makes Razorpay reachable and keeps it off by default, in one place that row 17 replaces.

## References

None. The design uses the project's own earlier specs (0001 to 0006) and the existing code. The exact Razorpay Payment Links and webhook field names are to be checked against Razorpay's current documentation at build time (child 0004 Follow up).
