# Payment Platform Backend

The NestJS API of a payment handling platform. Customers pay invoices through Stripe, Razorpay or Cashfree, the backend picks the gateway, and verified webhooks decide the payment status and the invoice allocation. Staff and admins search, reconcile and refund. It pairs with [payment-platform-frontend](https://github.com/koushikpuppala/payment-platform-frontend), whose server is its only client.

## What is included

- NestJS 12 (Express, ESM), routes under `/api/v1`, OpenAPI document in `openapi.json`
- PostgreSQL 17 with Prisma 7, 22 tables with database level money rules, Redis cache
- Email and password sign in for customer, staff and admin, with recovery, lock and permissions
- Three gateway adapters, weighted routing, signed webhooks, reconcile, refunds, an outbox with a worker
- An audit trail, rate limits, security headers, redacted logs
- Biome, Vitest and Supertest, a payment scenario matrix, Docker, GitHub Actions

## Run it

You need Node, pnpm and Docker.

```bash
pnpm install
cp .env.example .env                # then set JWT_ACCESS_SECRET (32 random bytes)
docker compose up -d --wait         # PostgreSQL, Redis and Mailpit (inbox on http://localhost:8025)
pnpm db:generate && pnpm db:migrate:dev
SEED_DEMO_DATA=true SEED_DEMO_PASSWORD='ChangeMe-Demo-12' pnpm db:seed   # demo customers, invoices, staff and admin
pnpm start:dev                      # http://localhost:8080
```

Or run the API in a container (applies the migrations on start):

```bash
docker compose --profile app up --build --wait
docker compose --profile app exec -e SEED_DEMO_DATA=true -e SEED_DEMO_PASSWORD='ChangeMe-Demo-12' app node dist/seed.js
```

Check it: `curl http://localhost:8080/api/health/ready`. The Swagger page is at `/api/docs` outside production. Demo users after the seed: `asha@example.test` (customer), `staff@example.test`, `admin@example.test`, all with the seed password.

Payments need provider test keys (`STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, and optionally `RAZORPAY_*` and `CASHFREE_*`). Without them the gateway is unavailable and a payment answers 503. For Stripe, `stripe listen --forward-to localhost:8080/api/v1/webhooks/stripe` prints the webhook secret. Razorpay is switched on and weighted by an admin in the frontend (`/admin/gateways`), and needs a public address for its webhook.

## Commands

```bash
pnpm check          # Biome (lint and format)
pnpm typecheck
pnpm build
pnpm test           # unit tests
pnpm test:e2e       # API tests, need docker compose up -d --wait
pnpm openapi:generate   # after any route or DTO change, then commit openapi.json
```

## Read next

| Document                                                                           | Covers                                                                                           |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| [docs/guides/architecture.md](docs/guides/architecture.md)                         | system, payment sequence and data model diagrams, transaction decisions                          |
| [docs/guides/auth-and-rbac.md](docs/guides/auth-and-rbac.md)                       | sign in, roles, permission keys, row scope                                                       |
| [docs/guides/gateways.md](docs/guides/gateways.md)                                 | adapters, routing, webhooks, reconciliation, refunds, outbox                                     |
| [docs/guides/routes-and-roles.md](docs/guides/routes-and-roles.md)                 | every route and page with its role                                                               |
| [docs/testing/payment-scenario-matrix.md](docs/testing/payment-scenario-matrix.md) | each payment scenario and its test                                                               |
| [docs/submission/README.md](docs/submission/README.md)                             | the assignment submission: full design, diagrams, schema, API, deployment and CI, open questions |
| [docs/guides/assignment-report.md](docs/guides/assignment-report.md)               | assumptions, edge cases, risks, trade offs, limitations, AI usage                                |
| [docs/scope/scope.md](docs/scope/scope.md) and [docs/specs](docs/specs)            | the plan and the decisions behind each feature                                                   |
| [AGENTS.md](AGENTS.md)                                                             | rules for working in this repository                                                             |
