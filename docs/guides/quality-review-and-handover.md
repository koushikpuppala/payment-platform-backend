# Quality review and handover

Reviewed on 2026-12-06. Two passes: a full run of every check in both repositories, and an independent read only review of the money paths by a second model, which read the code and ran nothing. Its findings were checked against the code, then fixed or listed below.

## Checks run

| Check | Backend | Frontend |
| --- | --- | --- |
| Type check | clean | clean |
| Unit tests | 425 pass | 1390 pass |
| API tests (real PostgreSQL) | 508 pass | not applicable |
| Production build | passes | passes |
| Lint and format | clean for `src` and `test` (one old config file is flagged) | a few warnings left in older tests |
| OpenAPI document matches the code | yes | types regenerated |
| Dependency audit (production) | 1 low | none |
| Docker image and Compose | API built, started, healthy, `/api/health/ready` ok, demo seed ran | Compose file valid, image built in CI only |

Not done: no real provider sandbox (Stripe, Razorpay, Cashfree) was called, no browser run of the screens, and the manual steps in each spec's `verify.md` were not executed by a person.

## Findings from the independent review

### Fixed

| # | Finding | Fix |
| --- | --- | --- |
| 1 | An expiry or cancellation event from Razorpay or Cashfree reports an amount paid of 0, which was treated as an amount mismatch, so the attempt never closed and the invoice could not be paid again | the amount and currency are checked only for a success; regression tests added |
| 2 | Cashfree: a refund retried after a timeout was refused for its repeated id and reported as failed, which could refund twice | the refund is looked up first and again after a refusal; failed only if it does not exist |
| 3 | Razorpay: a refund retried after a timeout had no idempotency and could refund twice | refunds of the payment are listed first and ours is reused |
| 4 | The 60 second claim lease was shorter than a batch of slow provider calls | lease is 5 minutes |
| 5 | Failed reconcile or refund calls counted toward a gateway going `down` | only creating payments counts toward health, and a reconcile answer lifts a `down` gateway |
| 7 | Change password kept taking guesses while the account was locked | refused while locked |
| 9 | A refund locked an attempt before checking it belongs to the payment | the lock includes the payment id |
| 10 | A refund event with no amount skipped the amount check | amount is required, currency is compared |

### Known limitations (not fixed)

| # | Finding | Why it is left |
| --- | --- | --- |
| 6 | After a real amount mismatch the attempt stays pending, is re checked on every reconcile interval, and a retry may say "just been paid" although nothing was applied | needs a "needs review" state on attempts and a scheduler skip, which is a small design change; staff can see the failed event in the review screen |
| 8 | `provider_refund_id` is saved inside the lock ordered transaction on the event path | impact is small; documented rule is to save it separately |
| 11 | Two read then write races: the resend limit of three an hour, and two admins switching off the last two gateways at once | low impact, needs a row lock on the user and on the gateway rows |
| 12 | `payment_events.payload` stores the whole provider event, which for Stripe includes the customer's email, name and phone | database only, never logged or returned; trim before any production use |
| 13 | A provider's real field names for Razorpay and Cashfree were written from documentation | run each against its sandbox before real use |
| 14 | A refund the provider never confirms stays pending until the provider's event arrives; there is no scheduled refund status check | add a `refund.check` job later |

### Areas the review checked and found sound

Double apply and over allocation, the counters against their formulas, webhook signatures (all three fail closed), authorization (every route states a permission and out of scope rows answer 404), no network call inside a transaction, and no token, key, password or email in logs, audit rows, outbox rows or API answers.

## What is left

- The scope file shows which workflow boxes are ticked: `Verify it`, `Test it` and the fresh model review are ticked only where they were run.
- Customer facing refund screen, partial payments, automatic refund of excess money, invoice creation, screens for branches, users and the audit log.
- Move the outbox worker to its own process if load grows.

## How to take this over

1. Read [architecture.md](architecture.md), then [gateways.md](gateways.md).
2. Start both repositories with the steps in their READMEs, seed the demo data, and run `pnpm test:e2e` in the backend.
3. Add provider test keys, run the Stripe CLI webhook forward, and walk the `verify.md` steps of specs 0006, 0007 and 0008 in order.
4. Pick up the limitations above, highest first: 6, then 12, then 13.
