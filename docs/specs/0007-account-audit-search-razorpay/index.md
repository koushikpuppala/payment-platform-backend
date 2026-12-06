# 0007. Audit trail, account recovery, staff payment search and Razorpay

**Date**: 2026-12-06
**Status**: Proposed

## Summary

This umbrella designs scope rows 12 to 15 as one slice: security and payment events get a real audit trail, customers can recover and protect their accounts, staff can find and review payments, and Razorpay becomes a second way to pay. Specs 0001 to 0006 already fix the stack, the tables, money rules, webhook handling and permissions, so this spec adds only what those left open. The four pieces are built in the order below, which is not the row order: the audit trail comes first because account recovery writes audit events.

## Structure

| Child | Row | What it decides |
| --- | --- | --- |
| [0001 Audit trail for security and payment events](0001-audit-trail.md) | 13 | new audit actions, how events are written, redaction, the read filters |
| [0002 Account recovery and session security](0002-account-recovery-session-security.md) | 12 | email verification, forgot and reset password, change password, sign out everywhere, lockout, suspend, the mail service, the account screens |
| [0003 Staff payment search and failure review](0003-staff-payment-search.md) | 14 | payment list with filters, the review detail, the two staff screens |
| [0004 Razorpay gateway](0004-razorpay-gateway.md) | 15 | Payment Links adapter, its webhook, the temporary gateway pick, the checkout address allow list |

## Requirements

Each child carries its own acceptance criteria (`AC-1` onward inside that child). This index holds only what crosses children.

**Cross child acceptance criteria**:
- **AC-1**: After child 0001, every one of these writes one audit row in the same transaction as the change: register, sign in, sign out (and refresh token reuse detection), sign out everywhere, change password, reset password, verify email, account lock, suspend or reactivate, and every payment and attempt status change from rows 8 and 9, including the two transitions that wrote none before. No audit row ever holds a password, token, hash, secret or email address.
- **AC-2**: After child 0004, one real Razorpay test mode payment works end to end next to Stripe: an INR invoice with Razorpay enabled opens a Razorpay payment link, the signed webhook marks the payment paid and allocates it, and the status page shows paid, using the same processing code as Stripe.
- **AC-3**: A customer who signs in after row 12 keeps working with no new step: email verification is a flag and a banner, never a block.

## Decision

**Chosen option**: Option 2, one umbrella with four ordered children, built Tracer Bullet style (audit first, then recovery, then the staff screens, then the second gateway).

Decisions the engineer made in the design conversation:
- Razorpay uses **Payment Links** (a hosted page, like Stripe Checkout), not the embedded checkout modal.
- The audit trail adds **event actions to the existing `AuditAction` enum**, in the same table, written through the same transaction call.
- Email verification is **a flag and a banner**, never a block.
- Login protection is **an account lock after 5 bad tries for 15 minutes**, using the existing `failed_login_count` and `locked_until` columns.
- One time links live **24 hours (verify) and 30 minutes (reset)**.
- The audit trail records **successes and lockouts, not every failed sign in**.
- Staff search is **a filtered list plus a detail page**.
- Until row 17, the gateway is **Razorpay for an INR invoice when Razorpay is enabled, otherwise Stripe**.

**Implementation skills**: `nestjs-production` (`nestjs/agent-skills`, `.claude/skills/nestjs-production/`) · `prisma-client-api` (`prisma/skills`, `.claude/skills/prisma-client-api/`) · `openapi-swagger-nestjs` (`davidcastagnetoa/skills`, `.claude/skills/openapi-swagger-nestjs/`) · `amazon-ses` (`aws/agent-toolkit-for-aws`, `.claude/skills/amazon-ses/`, only as background for a later SES switch)

## Cross child contract

**New error codes** (add to `ERROR_CODES` in the same change as the route that throws each; never type a status next to a code):

| Code | Status | Thrown by |
| --- | --- | --- |
| `TOKEN_INVALID` | 400 | verify email or reset password with an unknown, used, expired or voided token (one answer for every reason) |
| `CURRENT_PASSWORD_WRONG` | 422 | change password with a wrong current password |
| `EMAIL_ALREADY_VERIFIED` | 409 | resend a verification mail to an already verified address |

**New configuration** (add each to `Configuration` and `.env.example`):
- `SMTP_HOST` (default `localhost`), `SMTP_PORT` (default `1025`), `SMTP_SECURE` (default `false`), `SMTP_USER` and `SMTP_PASSWORD` (optional), `MAIL_FROM` (default `Payments <no-reply@payments.local>`).
- `VERIFY_TOKEN_TTL_HOURS` (default 24), `RESET_TOKEN_TTL_MINUTES` (default 30), `LOGIN_LOCK_THRESHOLD` (default 5), `LOGIN_LOCK_MINUTES` (default 15).
- `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` (all optional; Razorpay has no adapter until the key pair is set).

**Interface change** (child 0004, but children 0001 and 0002 must not depend on the old shape): `GatewayAdapter.verifyWebhook` takes `(rawBody, headers)` instead of `(rawBody, signature)`, because each gateway names its own signature header.

**Amendments to rules in `AGENTS.md`**: the audit rule "do not write to `audit_logs` any other way" stays true, because `recordChange` and `recordInTransaction` remain the only writers. Child 0001 adds no new writer; it widens `AuditAction` and `AuditEntry`.

## Build plan

Ordered by the Tracer Bullet approach: the thin shared piece first (the audit actions that recovery needs), then each feature end to end.

1. Row 13, backend: child 0001 build plan, satisfies child 0001 **AC-1** to **AC-7**, and cross child **AC-1**
2. Row 12, backend and frontend: child 0002 build plan, satisfies child 0002 **AC-1** to **AC-12**, and cross child **AC-1**, **AC-3**
3. Row 14, backend and frontend: child 0003 build plan, satisfies child 0003 **AC-1** to **AC-8**
4. Row 15, backend and frontend: child 0004 build plan, satisfies child 0004 **AC-1** to **AC-9**, and cross child **AC-2**

## Consequences

**Positive**:
- Investigations get one place to look: sign in, lockout, reset and payment changes are all in `audit_logs`, readable by one permission.
- Hosted pages for both gateways keep card data off your servers and pages, so the compliance scope stays small and the frontend needs no gateway script.
- Account recovery uses the tables spec 0002 already made, so there is one new migration (the audit actions) and nothing else.

**Negative / tradeoffs**:
- Mail is sent without waiting and without a retry, because the outbox only arrives in row 18. A failed send is logged and the customer asks again.
- Razorpay Payment Links have no idempotency header, so a retry after a crash must look the link up first (child 0004 AC-4), which is one extra provider call on that rare path.
- Staff and admin have no change password or sign out everywhere screen in this slice. The API exists, the screens are deferred.
- Account lock can be used to annoy one customer by guessing their password wrong on purpose. The lock lasts 15 minutes and is the accepted cost.

**Neutral**:
- Rows 12 to 15 add one migration (`audit_event_actions`) and no new table.
- `// Row 13:` comments in `auth.service.ts` are filled in by child 0001.

## Follow-up

- [ ] Send mail through the outbox with retries once row 18 exists (children 0002 and 0004 call one `MailService`, so only its internals change).
- [ ] Staff and admin screens for change password and sign out everywhere.
- [ ] Partial payments on a Razorpay link (a partial payment arrives as an ignored event today, see child 0004 AC-6).
- [ ] An admin list of audit events with a screen (row 22 or later). The API is enough until then.
- [ ] Switch `MailService` to AWS SES for a demo deployment (the `amazon-ses` skill is installed for this).

## Rationale

The full reasoning is in [rationale.md](rationale.md).
