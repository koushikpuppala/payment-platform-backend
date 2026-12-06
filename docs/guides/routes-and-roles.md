# Routes and roles

Every route and who may call it. Generated from the controllers when this page was written; `openapi.json` is the contract and the route scan test (`test/permissions.e2e-spec.ts`) keeps every route's protection stated. Customers, staff and admin each also pass the row scope rule (customer: own rows, staff: their branches, admin: all) on invoice, payment and refund reads.

| Method | Route | Protection |
| --- | --- | --- |
| GET | `/api/health` | public (open) |
| GET | `/api/health/ready` | public (open) |
| GET | `/api/v1/admin/overview` | gateways.manage |
| GET | `/api/v1/audit-logs` | audit.read |
| POST | `/api/v1/auth/change-password` | any signed in user |
| POST | `/api/v1/auth/forgot-password` | anonymous (service key) |
| POST | `/api/v1/auth/login` | anonymous (service key) |
| POST | `/api/v1/auth/logout` | anonymous (service key) |
| POST | `/api/v1/auth/logout-all` | any signed in user |
| GET | `/api/v1/auth/me` | any signed in user |
| POST | `/api/v1/auth/refresh` | anonymous (service key) |
| POST | `/api/v1/auth/register` | anonymous (service key) |
| POST | `/api/v1/auth/reset-password` | anonymous (service key) |
| POST | `/api/v1/auth/verify-email` | anonymous (service key) |
| POST | `/api/v1/auth/verify-email/resend` | any signed in user |
| GET | `/api/v1/branches` | branches.manage |
| POST | `/api/v1/branches` | branches.manage |
| PATCH | `/api/v1/branches/:id` | branches.manage |
| GET | `/api/v1/gateways` | gateways.manage |
| PUT | `/api/v1/gateways/:gateway` | gateways.manage |
| GET | `/api/v1/invoices` | invoices.read |
| GET | `/api/v1/invoices/:id` | invoices.read |
| GET | `/api/v1/outbox` | gateways.manage |
| POST | `/api/v1/outbox/:id/requeue` | gateways.manage (audited) |
| GET | `/api/v1/payments` | payments.read |
| POST | `/api/v1/payments` | payments.create |
| GET | `/api/v1/payments/:id` | payments.read |
| POST | `/api/v1/payments/:id/reconcile` | payments.reconcile |
| GET | `/api/v1/payments/:id/review` | payments.reconcile |
| GET | `/api/v1/refunds` | payments.read |
| POST | `/api/v1/refunds` | refunds.create |
| GET | `/api/v1/users` | users.manage |
| POST | `/api/v1/users` | users.manage |
| PUT | `/api/v1/users/:id/branches` | users.manage |
| PATCH | `/api/v1/users/:id/status` | users.manage |
| POST | `/api/v1/webhooks/cashfree` | public (signature) |
| POST | `/api/v1/webhooks/razorpay` | public (signature) |
| POST | `/api/v1/webhooks/stripe` | public (signature) |

Anonymous routes need the service key (`x-api-key`) but no user. Public routes (health, the three webhooks) need neither.

## Pages

| Area | Page | Role |
| --- | --- | --- |
| auth | `/sign-in`, `/register`, `/forgot-password`, `/reset-password`, `/verify-email` | open |
| customer | `/invoices`, `/invoices/[id]`, `/payments/[id]`, `/account` | customer |
| staff | `/staff/payments`, `/staff/payments/[id]` | staff |
| admin | `/admin`, `/admin/payments`, `/admin/payments/[id]`, `/admin/gateways` | admin |
