# Payment scenario matrix

Every scenario the assignment names, and the test that proves it. All providers are fakes: no test calls Stripe, Razorpay or Cashfree and no real money moves. The tests run in CI with `pnpm test` (unit) and `pnpm test:e2e` (API, against PostgreSQL). Every money test ends with `assertCountersConsistent`, which recomputes each stored counter from its source rows.

The scenarios marked **x3** run once for each provider (Stripe, Razorpay, Cashfree) in `test/paymentMatrix.e2e-spec.ts`, with that provider's own signature and event shape.

| # | Scenario | Test | Providers |
| --- | --- | --- | --- |
| 1 | Success | `paymentMatrix` S1, `payments`, `webhooks` | x3 |
| 2 | Failure (payment failed or expired) | `paymentMatrix` S5, `webhooks` (failures and late events) | x3 |
| 3 | Duplicate request (same idempotency key) | `payments` (idempotency), `refunds` (idempotency) | Stripe path, same code for all |
| 4 | Duplicate webhook | `paymentMatrix` S2, `webhooks`, `razorpay` (event id replay), `cashfree` | x3 |
| 5 | Delayed and out of order webhook | `paymentMatrix` S5, `webhooks` | x3 |
| 6 | Invalid signature | `paymentMatrix` S3, `webhooks`, `razorpay`, `cashfree`; unit: `razorpay.adapter.spec`, `cashfree.adapter.spec` | x3 |
| 7 | Amount or currency mismatch | `paymentMatrix` S4, `reconcile` | x3 |
| 8 | Gateway timeout | `payments` (provider failures), `gatewayRouting` (health) | Stripe path; the call helper is shared (`callProvider.spec`) |
| 9 | Retry (new attempt after failure) | `retry`, `payments` | shared code |
| 10 | Pending attempt reconciled before a retry | `retry` | shared code |
| 11 | Refund (partial, full, capped, refused, provider down) | `paymentMatrix` S7, `refunds` | x3 |
| 12 | Multiple successes | `paymentMatrix` S8, `retry`, `webhooks` | Razorpay and Stripe together |
| 13 | Allocation limit (never over the amount due) | `paymentMatrix` S8, `webhooks` (over allocation), database CHECKs in `dataModel` | shared code |
| 14 | India weighted routing | `routing.service.spec` (10,000 seeded rolls within 3 percent), `gatewayRouting` | shared code |
| 15 | International payments use Stripe only | `routing.service.spec`, `gatewayRouting` | shared code |
| 16 | Disabled gateway never gets a new attempt | `routing.service.spec`, `gatewayRouting`, `razorpay` | shared code |
| 17 | Reconciliation | `paymentMatrix` S6, `reconcile` | x3 |
| 18 | Unknown payment in a webhook | `paymentMatrix` S9, `webhooks` | Stripe, same code for all |
| 19 | Background work: retry, dead job, requeue, lease | `outbox` | shared code |
| 20 | Who may do what | `permissions` (the matrix and the route scan), `provisioning`, `paymentSearch` | not provider specific |
| 21 | Audit of every money change, no secret in a log | `auditTrail` (coverage and leak scan) | not provider specific |

## How to run

```bash
pnpm test        # unit tests, beside the code
pnpm test:e2e    # API tests, needs docker compose up -d --wait and the app_test database
```

CI runs both on every pull request (`.github/workflows/test.yml`).
