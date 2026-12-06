# 0005. Branches and staff provisioning (scope row 11)

## Summary

An admin can create branches and create staff or admin accounts through the API, giving each staff user their branches and an initial password. Public registration keeps creating customers only. Staff see only the invoices and payments of the branches they are assigned to. There are no screens in this row.

## Requirements

**User stories**:
- As an admin, I want to create a staff user and assign branches so that staff can work only in their own branches.
- As an admin, I want to change a staff user's branches later.
- As a customer, I want no way to turn myself into staff by registering.

**Acceptance criteria**:
- **AC-1**: `POST /api/v1/users` (permission `users.manage`) with `{ email, password, role, branchIds }` creates a user with the role `staff` or `admin` and no customer row, answers 201 with the user (id, email, role, status, branchIds) and never returns or logs the password. `role` other than `staff` or `admin` answers `422 ROLE_NOT_ALLOWED` (the role is checked in the service, not with an `@IsIn` validator, which would answer 400). A taken email (case insensitive) answers `409 EMAIL_TAKEN`. The password follows the same rules as register (Unicode code points, never trimmed), hashed with the existing Argon2id service.
- **AC-2**: A `staff` user needs at least one branch id and every branch must exist and be active (`404 BRANCH_NOT_FOUND`, `409 BRANCH_INACTIVE`). An `admin` is created with an empty `branchIds` (admins see all branches), otherwise `422 UNPROCESSABLE`.
- **AC-3**: `PUT /api/v1/users/:id/branches` (`users.manage`) replaces a staff user's branch set in one transaction, with the same checks as AC-2. It answers `422 UNPROCESSABLE` for an admin or a customer. The change applies on the staff user's next request without signing in again, because the scope is read from `user_branches` each time.
- **AC-4**: `POST /api/v1/branches`, `GET /api/v1/branches` (paginated, `active` filter) and `PATCH /api/v1/branches/:id` (`name`, `active`) require `branches.manage`. `code` is 2 to 16 characters of `A-Z`, `0-9` and `_`, unique (`409 CONFLICT` on a repeat), and never changes after creation. Deactivating a branch stops new assignments to it and leaves existing assignments and records visible.
- **AC-5**: `GET /api/v1/users` (`users.manage`, paginated, `role` filter `staff` or `admin`) returns id, email, role, status and branch ids, so an admin can find ids to assign.
- **AC-6**: Public `POST /api/v1/auth/register` still creates only customers: a body containing `role` or `branchIds` is rejected with `400 VALIDATION_FAILED`, and no staff or admin user exists after any register call. Customers and staff calling the admin routes get 403.
- **AC-7**: Staff scoping is proven end to end: a staff user of branch A lists branch A's invoices and reads an invoice and a payment (`GET /payments/:id`) of branch A, gets 404 for branch B's, and after being moved to branch B sees B's and not A's. (There is no payment list route in this slice.) Creating a user, creating or changing a branch, and changing a branch set each write one in transaction audit row.

## Decision

**Chosen option**: Option 1, the admin sets an initial password in the request, in a new `users` module and `branches` module.

**Implementation skills**: `nestjs-production` (`nestjs/agent-skills`, `.claude/skills/nestjs-production/`) · `prisma-client-api` (`prisma/skills`, `.claude/skills/prisma-client-api/`) · `openapi-swagger-nestjs` (`davidcastagnetoa/skills`, `.claude/skills/openapi-swagger-nestjs/`)

Rejected: emailing a set password link (needs the email module and reset tokens, which belong to row 12 and would pull it forward).

## Feature design

**Data model sketch**: no change. Uses `users`, `roles`, `branches`, `user_branches` from spec 0002. Staff and admin have no `customers` row and no stored name (`/auth/me` returns `name: null` for them, as today).

**API surface**:

| Endpoint | Method | Key inputs | Key outputs | Auth | Key errors |
| --- | --- | --- | --- | --- | --- |
| `/api/v1/users` | POST | `email`, `password`, `role` (`staff` or `admin`), `branchIds` uuid[] | user without password | `users.manage` | 400, 404, 409, 422 |
| `/api/v1/users` | GET | `page`, `limit`, `sort`, `role` | page of users | `users.manage` | 400 |
| `/api/v1/users/:id/branches` | PUT | `branchIds` uuid[] | user with branch ids | `users.manage` | 404, 409, 422 |
| `/api/v1/branches` | POST | `code`, `name` | branch | `branches.manage` | 400, 409 |
| `/api/v1/branches` | GET | `page`, `limit`, `sort`, `active` | page of branches | `branches.manage` | 400 |
| `/api/v1/branches/:id` | PATCH | `name`, `active` (optional) | branch | `branches.manage` | 400, 404 |

**Value sourcing**:

| Action | Value produced or displayed | Source |
| --- | --- | --- |
| Create user | `role_id` | the `roles` row named by the request `role`, only `staff` or `admin` |
| Create user | `password_hash` | the request password through the Argon2id service |
| Create user | `status`, counters | defaults (`active`, 0) |
| Create user | the email form stored | `normaliseEmail(email)` |
| Assign branches | rows | `user_branches` from the request `branchIds`, after checking each branch is active |
| Branch list | `active` filter | the `active` query value, default all |
| Audit rows | actor | `req.auth.userId` |

**Key invariants**: no public path creates a staff or admin user; a staff user always has at least one branch; admins have none; a branch code is unique and immutable; the password is never returned or logged.

**Security model**: admin only, through permission keys (`users.manage`, `branches.manage`) and the default write rate limit. Authorization is on the backend. The initial password is known to the admin who set it until the staff user changes it (follow up in the umbrella). Audit rows for every change.

**Configuration required**: none.

**Critical test scenarios**:
- Happy path: admin creates a branch, creates a staff user in it, the staff user signs in and sees only that branch's invoices, verifies **AC-1**, **AC-4**, **AC-7**
- Failure case: duplicate email, duplicate code, inactive branch, unknown branch, staff with no branches, verifies **AC-1** to **AC-4**
- Auth/permission: customer and staff get 403 on every route; a register body with `role` is 400 and creates nothing, verifies **AC-6**
- Live scope: replace the branch set and the next request reflects it, verifies **AC-3**, **AC-7**
- Audit: each change writes one audit row in its transaction, verifies **AC-7**

## Build plan

1. Backend: `branches` module (create, list, patch) with code rules, `branches.manage`, satisfies **AC-4**
2. Backend: `users` module (create, list, replace branches) with role and branch checks and the Argon2id service, `users.manage`, satisfies **AC-1**, **AC-2**, **AC-3**, **AC-5**
3. Backend: in transaction audit rows for each change, satisfies **AC-7**
4. Backend: API tests for the scenarios above plus the staff scope end to end through the invoices and payments services, satisfies **AC-1** to **AC-7**
5. Backend: regenerate `openapi.json`, then frontend `pnpm api:sync` and `pnpm api:generate` (types only, no screens), satisfies **AC-1** to **AC-5**

## Consequences

**Positive**: staff and admin accounts exist only through an authorized, audited path; branch scoping is proven.

**Negative / tradeoffs**: no screens, so admins use the API directly until a later row; the admin knows the initial password.

**Neutral**: no migration. Staff names are not stored, so staff show as their email in later screens.

## Follow-up

- [ ] A `users.name` column or a staff profile, if screens need staff names.
