# 0008. Rationale

## Context

Rows 16 to 22 finish the payment platform's money movement. The tables and counters already exist (spec 0002), the webhook processing is one transaction (spec 0006), and rows 12 to 15 added the audit trail, recovery, staff search and Razorpay. What is missing is the third gateway, admin control of routing, reliable background work, safe retries, reconciliation, refunds and admin visibility.

## Options considered

1. **Separate specs per row**: rejected, the rows share the adapter interface, the processing path, the outbox and the audit rules.
2. **One umbrella for rows 16 to 22 (chosen)**: shared contracts live once.
3. **Build from the scope text**: rejected, rows 17 to 21 are marked as needing decisions.

## Rationale

- **Postgres outbox with a scheduled poller** (engineer's choice): the table exists, a claim with `SKIP LOCKED` is safe across instances, and it avoids a second queue to keep consistent with the database. BullMQ stays an option if volume grows.
- **Reconcile reuses the webhook processing** with a synthetic dedupe key: one code path decides money, and a late real webhook becomes a normal repeat.
- **Refund counters move at creation**: the cap is enforced under the payment lock, so parallel refunds cannot exceed it; a failed refund gives them back.
- **Weighted routing with health**: matches the scope; an injectable random source makes the spread testable.
- **Cashfree over `fetch`**: no new SDK, the same pattern as the other adapters, and no change to the restricted import rule.

## References

None. Provider field names are to be checked against each provider's sandbox at build time.
