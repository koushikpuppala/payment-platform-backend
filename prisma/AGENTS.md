# Prisma

## Overview

The database layer for PostgreSQL: the schema (split into files) and the migration history. The payment data model is [spec 0002](../docs/specs/0002-payment-data-model/index.md): 22 tables plus `audit_logs`, built in four migrations and a fifth, `refund_integrity`, added after review. The database itself refuses the mistakes that matter with money (over allocation, two live payments for one invoice, a duplicate webhook, a payment that does not match its invoice), so a bug in a service shows up as a database error. Prisma 7 builds a typed client from the schema into `src/generated/prisma`, which is not committed. The app reaches the database only through `DatabaseService` in `src/database`.

## Key files

| File                                        | Owns                                                                                           |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| schema.prisma                               | the generator (where the client goes, the `partialIndexes` preview feature) and the datasource |
| schema/<model>.prisma                       | one model per file, named after it. An enum used by one model sits in that file                |
| schema/enums.prisma                         | the two shared enums, `Currency` and `Gateway`                                                 |
| schema/auditLog.prisma                      | the `AuditLog` model and `AuditAction` enum. Written only by `AuditLogService`                 |
| migrations/                                 | the SQL history, one folder per change, plus `migration_lock.toml`                             |
| ../prisma.config.ts                         | schema folder, migrations path, `DATABASE_URL` and the optional `SHADOW_DATABASE_URL`          |
| ../src/generated/prisma                     | the generated client (gitignored, rebuilt by `pnpm db:generate`)                               |
| ../src/database/seedReferenceData.ts        | the idempotent seed: three roles, one config and one health row per gateway                    |
| ../test/dataModel.e2e-spec.ts               | proves every rule below against PostgreSQL, one test per rule, with the exact constraint name  |
| ../test/helpers/assertCountersConsistent.ts | recomputes every stored counter from its source rows (formulas below)                          |

## Table map

| Migration                  | Tables                                                                                                                                                                                                               |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `identity`                 | roles, permissions, role_permissions, branches, users, user_branches, sessions, user_tokens                                                                                                                          |
| `billing`                  | customers, service_references, invoices, invoice_items                                                                                                                                                               |
| `payments`                 | payments, payment_attempts, payment_events, allocations, refunds, credit_notes, idempotency_keys                                                                                                                     |
| `operations`               | gateway_configs, gateway_health, outbox_events (and `audit_logs.created_at` becomes `timestamptz(3)`)                                                                                                                |
| `refund_integrity`         | no new table: `refunds.allocation_id`, two CHECKs and two triggers (see below)                                                                                                                                       |
| `installation_jobs`        | installation_jobs, job_submissions, job_materials, job_evidence (Option B, ten CHECKs, partial unique indexes: one open job per service reference, one accepted submission per job, one installed device per serial) |
| `installation_job_indexes` | two plain indexes on foreign key columns the guard test requires                                                                                                                                                     |

Relationships: a user has one customer. An invoice has many payments, but at most one live one (`pending` or `failed`). A payment has many attempts, at most one in flight (`created` or `pending`). A refund belongs to one succeeded attempt and has at most one credit note. A refund that reverses allocation names that allocation (`refunds.allocation_id`, a composite key to the payment's own allocation). Excess refunds (`reason = excess_collection`) name none and issue no credit note.

## Commands

```bash
docker compose up -d --wait               # PostgreSQL must be running for anything that connects
pnpm db:generate                          # rebuild the client: after install and after schema edits
pnpm db:migrate:dev --name <what_changed> # write the SQL, apply it, regenerate the client (needs a terminal)
pnpm db:migrate:dev --create-only --name <what_changed> # write the SQL only, so you can add hand written SQL first
pnpm db:migrate:deploy                    # apply existing migrations (production and CI)
pnpm db:drift                             # replay the migrations in SHADOW_DATABASE_URL and fail if the schema files differ
pnpm db:studio                            # browse the data
pnpm db:format                            # format the schema files
```

## Conventions

- One model per file in `schema/`, named in camelCase after the model (`projectGallery.prisma`). Keep `schema.prisma` to the generator and datasource.
- Every model follows `auditLog.prisma`: a `uuid(7)` id stored as `@db.Uuid`, camelCase fields mapped to snake_case columns with `@map`, a plural table name with `@@map`, and named indexes (`map: "<model>_<columns>_index"`, `_unique` for unique ones). Enums are upper case in Prisma and lower case in the database (`PENDING @map("pending")`), like `AuditAction`.
- Every table has `created_at` and `updated_at`, both `@db.Timestamptz(3)`, with `now()` defaults so raw SQL need not supply them (`updatedAt` is `@default(now()) @updatedAt`).
- Money is a `bigint` column named `<what>_minor` with a `currency Currency` column on the same row. Invoice items are the one exception: they inherit the invoice's currency. Never a float.
- Every status is a Postgres enum with a default.
- Every `@relation` sets `onDelete: Restrict, onUpdate: Restrict` explicitly. Prisma's own defaults are `SetNull` and `Cascade`, which would break the rule that financial rows are never deleted or re keyed. Users are suspended, not deleted.
- Every `*_id` column that is not already the start of a unique or composite index gets its own index, because Postgres does not index foreign keys by itself.
- Change the schema, then run `pnpm db:migrate:dev --name <what_changed>`, and commit the new migration folder together with the schema change.
- Never edit a migration that has been applied, and never edit `src/generated`.
- Only services use the database, through `DatabaseService`. Controllers never import the generated client.
- Prisma 7 connects through a driver adapter (`@prisma/adapter-pg`). The connection string lives in `prisma.config.ts` for the CLI and in `Configuration` for the app, never in the schema.
- `prisma` and `@prisma/client` stay on the same version. `prisma` is a dependency, not a dev dependency, because the Docker entrypoint runs `prisma migrate deploy`.

## SQL Prisma cannot express

- **CHECK constraints** are hand written SQL at the end of the migration that creates the table. Prisma has no syntax for them and never reports them as drift. Name them `<table>_<rule>_check`, and say in a comment at the top of the model file which CHECKs the table has. To change one, add a new migration that drops and re adds it.
- **Partial indexes** are declared in the schema with `where: raw("...")`, through the `partialIndexes` preview feature (spike result, Prisma 7.10.1). Write the predicate with `=` and `OR`, never `IN (...)`: Postgres stores `IN` as `= ANY (ARRAY[...])`, and `prisma migrate diff` then reports a false difference on every run. `status = 'pending' OR status = 'failed'` round trips with no drift.
- **Triggers** are hand written SQL too, and invisible to Prisma and to `pnpm db:drift`, so a catalog test (`pg_trigger`) proves they exist. There are two, both raising 23514 with a named constraint: `credit_notes_refund_succeeded` (a credit note only for a `succeeded` refund) and `refunds_status_final` (a refund cannot change status once it has left `pending`). A later migration must not drop them. Status is kept out of every foreign key on purpose, because a column of a unique index takes the stronger row lock when it is updated (see Lock order).
- **Composite foreign keys** are normal `@relation(fields: [a, b], references: [a, b])`. The referenced columns need a `@@unique` of exactly those columns, which is why several tables carry extra unique keys such as `(id, invoice_id, currency)`. They stop a payment, attempt, allocation, refund, credit note or event from pointing at a row that does not match.
- **The audit column change** in `operations` has a hand edited `USING "created_at" AT TIME ZONE 'UTC'`, because the old column held UTC wall clock time without a zone.
- `pnpm db:drift` (and the CI step) catches a schema file that disagrees with the migrations. The API tests catch a missing CHECK or trigger.

## Counters

Some columns are stored totals, so the database can enforce a rule on them with a CHECK. Each is changed only inside a transaction that holds the locks below, and `assertCountersConsistent(db)` (in `test/helpers`) checks that each equals its formula. Rows 9, 19 and 21 call it in their own tests.

| Counter                                                      | Formula                                                                                                                     |
| ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| `invoices.allocated_minor`                                   | sum of `allocations.amount_minor` minus sum of succeeded `refunds.allocation_reversed_minor`                                |
| `invoices.credited_minor`                                    | sum of succeeded `refunds.allocation_reversed_minor` (equals sum of `credit_notes.amount_minor`)                            |
| `allocations.reversed_minor`                                 | sum of pending and succeeded `refunds.allocation_reversed_minor` for that allocation (`refunds.allocation_id`)              |
| `payments.collected_minor`                                   | sum of succeeded `payment_attempts.amount_minor`                                                                            |
| `payments.refunded_minor`, `payment_attempts.refunded_minor` | sum of pending and succeeded `refunds.amount_minor`, per payment and per attempt                                            |
| `payments.excess_minor`                                      | `collected_minor` minus sum of `allocations.amount_minor` minus sum of pending and succeeded `refunds.excess_portion_minor` |

- Amount due = `total_minor - credited_minor - allocated_minor`, and 0 when the invoice is `void`. It is derived, never stored.
- A refund moves the same amount from allocated to credited, so the due amount never rises and an invoice never reopens.
- Screens show the refunded amount as the sum of succeeded refund rows. The counters include pending refunds and exist for limits only.
- The success rule, the state transitions and the refund lifecycle are in spec 0002 (`## Feature design`). Rows 9, 19 and 21 implement them. The database allows any enum value, so services enforce the arrows.

## Lock order

Every money transaction locks rows with `SELECT ... FOR NO KEY UPDATE` in this order: **invoice, then payment, then allocation, then attempt, then refund** (attempt creation included). Two writers then queue up instead of deadlocking or failing late on a CHECK.

- **Why not `FOR UPDATE`:** every child insert (event, attempt, refund, allocation, credit note) takes `FOR KEY SHARE` on its parents, and `FOR UPDATE` conflicts with that, so a webhook insert could deadlock with a refund.
- **Key columns:** a money transaction never changes a column of a non partial unique index or composite key target, because that update takes the stronger lock. Status and counter columns are in no such index on purpose. Keep it that way: never add `status` to a key.
- **The two exceptions** are `payment_attempts.provider_reference` and `refunds.provider_refund_id`, written once after creation (null to the gateway's answer). Save each in its own single statement transaction, outside the lock order, holding no other lock.
- **Webhooks:** store the event row first, in its own short transaction (it only takes `FOR KEY SHARE`), then read the ids without locking, lock in the order above and read again before deciding.

## Gotchas

- Build, tests and lint need the generated client, so run `pnpm db:generate` after `pnpm install` and after every schema change. CI and the Dockerfile do it for you.
- Prisma 7 does not read `.env`. `prisma.config.ts` loads it with `process.loadEnvFile`, and Docker passes real environment variables.
- When `DATABASE_URL` is not set, `prisma.config.ts` uses a placeholder, so `prisma generate` works without a database. Commands that connect then fail with a clear "can't reach database" error.
- `uuid(7)` is generated by Prisma Client in the app, not by PostgreSQL. A row inserted with raw SQL needs an id of its own.
- `pnpm db:drift` needs `SHADOW_DATABASE_URL` pointing at an empty database you create yourself. Without it Prisma stops with "You must set `datasource.shadowDatabaseUrl`". `migrate dev` does not need it.
- The container runs `prisma migrate deploy` on every start. Set `RUN_MIGRATIONS=false` when a separate deploy step already ran it.
- `pnpm test:e2e` runs on the separate `app_test` database and empties its tables. `test/resetDatabase.ts` truncates every table and then calls `seedReferenceData`, so every test starts with the three roles and the gateway rows. Permissions join the seed with row 10. Spec 0001 also plans a compiled seed (`node dist/seed.js`) for the first admin, which does not exist yet and should call `seedReferenceData`.
- `seedReferenceData` fills each table with `createMany({ skipDuplicates: true })` (`INSERT ... ON CONFLICT DO NOTHING`), so running it never undoes a weight or flag an admin changed, and two seeds at once do not collide. Do not use `upsert` with an empty `update` for this: Prisma then sends a `SELECT` followed by an `INSERT`, which races.
- When a bad row breaks several CHECKs, Postgres reports the first one by name. Keep that in mind when you write a constraint test.
- `credit_notes.number` comes from a Postgres sequence, so a rolled back insert leaves a gap. That is accepted.
- `idempotency_keys.resource_id` and `outbox_events.aggregate_id` name rows in tables that depend on another column, so they are not foreign keys.
- Spec 0001 (rule 13) wants `timestamptz(3)` columns and `bigint` money columns on every new model. The `Note` model that used plain timestamps was removed (migration `remove_notes`).

_Drafted by /audit from the repo, worth a quick human pass. Edit freely: once a line stops matching this draft, later runs treat it as curated and will flag rather than overwrite it._
