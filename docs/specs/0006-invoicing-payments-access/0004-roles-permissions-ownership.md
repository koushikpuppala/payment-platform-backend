# 0004. Roles, permissions and ownership checks (scope row 10)

## Summary

The three roles get granular permission keys, one guard enforces them, and one scope service decides which invoice and payment rows each person may see. The temporary role checks from rows 7 and 8 and the audit log route are replaced. A scan test makes sure every route states how it is protected, so a new route cannot ship open by accident.

## Requirements

**User stories**:
- As an admin, I want staff to be unable to change gateway routing so that money flow stays under my control.
- As a customer, I want no way to read another customer's invoice or payment.
- As a developer, I want a route to fail closed if I forget to protect it.

**Acceptance criteria**:
- **AC-1**: `pnpm db:seed` and the test reset helper seed the nine permission keys and the role grants in the umbrella matrix, idempotently (running twice changes nothing).
- **AC-2**: `@RequirePermission('<key>')` marks a route. A `PermissionGuard` (an `APP_GUARD` after `AccessTokenGuard`, so the order is rate limit, service key, access token, permission) answers `403 FORBIDDEN` when the caller's role lacks the key. `req.auth` carries the role's permission keys, loaded with the user on every request, so a changed grant applies on the next request.
- **AC-3**: Every route is protected by exactly one of: `@Public()`, `@AllowAnonymous()` (logout and register style routes), `@RequirePermission(...)`, or a new explicit `@AnySignedInUser()` (used only by `me` style routes). The stand in `@RequireRole` is gone from `src/modules`: invoices use `invoices.read`, payment creation `payments.create`, payment read `payments.read`, the audit log route `audit.read`. A scan test over the routes fails on a route with none of these and on any use of `RequireRole` under `src/modules`, and `PermissionGuard` also denies a non public route that declares nothing at run time (fail closed even if the scan is skipped).
- **AC-4**: `AccessScopeService` implements the umbrella scope rule for invoices and payments: customer by `customers.user_id`, staff by `user_branches`, admin all. A staff user with no branch assignment sees nothing (empty list, 404 on detail). The invoice and payment services take their visible rows from this one service.
- **AC-5**: A customer reading another customer's invoice or payment answers `404 NOT_FOUND` (same body as a missing id). Staff reading an invoice or payment in another branch answers 404. Admin reads any.
- **AC-6**: `GET /api/v1/gateways` (new, small) lists the three gateway configs (gateway, enabled, weight) and requires `gateways.manage`: admin 200, staff 403, customer 403, no token 401. Changing routing weights arrives in row 17 under the same key.
- **AC-7**: Frontend: each protected page declares the role it is for through `requireUser({ roles })`. A signed in user of another role is redirected to their own landing page (`LANDING_PATHS`), not shown a 403. Each of the three shells lists only its own role's links. The scan test (`src/test/protectedPages.test.ts`) also fails when a protected page declares no role.
- **AC-8**: Tests prove each cell of the matrix for one route per permission key, the fail closed scan, and that a permission change in the database takes effect on the next request without signing in again.

## Decision

**Chosen option**: Option 1, granular keys with `@RequirePermission` plus a separate row scope service.

**Implementation skills**: `nestjs-production` (`nestjs/agent-skills`, `.claude/skills/nestjs-production/`) · `prisma-client-api` (`prisma/skills`, `.claude/skills/prisma-client-api/`)

Rejected: role checks only (the permission tables from row 3 would sit unused, and later reconcile and refund rows would get coarse); a policy library such as CASL (a new dependency for three roles and nine keys).

## Feature design

**Data model sketch**: no change. Uses `roles`, `permissions`, `role_permissions`, `user_branches` from spec 0002; this row only seeds data.

**API surface**:

| Endpoint | Method | Key inputs | Key outputs | Auth | Key errors |
| --- | --- | --- | --- | --- | --- |
| `/api/v1/gateways` | GET | none | list of gateway, enabled, weight | `gateways.manage` | 401, 403 |
| existing invoice, payment and audit log routes | any | unchanged | unchanged | permission per umbrella matrix | 403, 404 |

**Value sourcing**:

| Action | Value produced or displayed | Source |
| --- | --- | --- |
| Guard | the caller's permission keys | `role_permissions` joined to `permissions` for `users.role_id`, loaded in the same step as the user check |
| Scope | the caller's customer id | `customers.user_id = req.auth.userId` |
| Scope | the caller's branch ids | `user_branches.user_id = req.auth.userId` |
| Seed | key list and grants | the umbrella matrix |
| Frontend | the role used for the redirect | `/auth/me` role (the token does not carry it), through `getCurrentUser` |

**Key invariants**: a route without a stated protection does not exist (scan test); a missing permission is 403, an out of scope row is 404; permissions are read from the database per request, never from the token.

**Security model**: three roles, nine keys, scope as above. Authorization is enforced on the backend only; the frontend redirect is a convenience. Compliance: access control over payment records is the audit relevant part, so denied access is logged at warn with ids only.

**Configuration required**: none.

**Critical test scenarios**:
- Happy path: each role calls its allowed route and gets 200, verifies **AC-2**, **AC-8**
- Auth/permission: the full matrix per key, verifies **AC-2**, **AC-6**
- Ownership: customer A cannot read customer B's invoice or payment; staff of branch A cannot read branch B, verifies **AC-5**
- Fail closed: a route with no decorator is caught by the scan, verifies **AC-3**
- Live grants: delete a `role_permissions` row and the next request is 403, verifies **AC-8**
- Frontend: a customer on `/admin` is redirected to `/invoices`, verifies **AC-7**

## Build plan

1. Backend: seed the permission keys and grants in `src/seed.ts` and the reset helper, satisfies **AC-1**
2. Backend: `@RequirePermission`, `@AnySignedInUser`, `PermissionGuard` (registered after `AccessTokenGuard`), and a `permissions: string[]` field on `AuthContext` (`src/types/auth.ts`) filled by the guard's existing session query through the role's `rolePermissions`, satisfies **AC-2**
3. Backend: `AccessScopeService` and use it in the invoices and payments services, satisfies **AC-4**, **AC-5**
4. Backend: replace every `@RequireRole`, add `GET /api/v1/gateways`, add the fail closed scan test, regenerate `openapi.json`, satisfies **AC-3**, **AC-6**
5. Backend: API tests for the matrix, ownership, branch scope and live grants, satisfies **AC-5**, **AC-8**
6. Frontend: `requireUser({ roles })` with the role redirect, per shell link lists, scan test update, satisfies **AC-7**

## Consequences

**Positive**: one reviewable place for who can do what and see what; fail closed by test.

**Negative / tradeoffs**: one extra query per request for permissions (kept small by one join); keys are seeded data, so a new key needs a seed change.

**Neutral**: `@RequireRole` stays defined but unused under `src/modules`.

## Follow-up

- [ ] Cache the permission list per role if profiling shows the per request query matters.
