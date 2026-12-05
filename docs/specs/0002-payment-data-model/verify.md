# Verify: payment data model · spec 0002 · updated 2026-12-05 (refund integrity added, AC-13; review follow ups)
_Steps derived from spec 0002 acceptance criteria. `/check verify` runs these; `/test` locks the durable ones._

## UI / manual
- [x] In psql, inside `BEGIN … ROLLBACK`, insert a succeeded refund with a credit note, then run `UPDATE refunds SET status = 'failed' WHERE id = …` → `ERROR … refunds_status_final_check`        → AC-13
- [x] In psql, inside `BEGIN … ROLLBACK`, insert a `pending` refund then a credit note for it → `ERROR … credit_notes_refund_succeeded_check`        → AC-13
- [x] In psql on the dev database, run `\d payments` → the partial unique index `payment_invoice_id_live_unique` (`WHERE status = 'pending' OR status = 'failed'`) is listed        → AC-5
- [x] In psql, run `\d payment_attempts` → the partial unique index `payment_attempt_payment_id_in_flight_unique` (`WHERE status = 'created' OR status = 'pending'`) is listed        → AC-5
- [x] Create a ledger like the one in `test/dataModel.e2e-spec.ts` (`buildLedger`), change one stored counter by 1 with `UPDATE`, then call `assertCountersConsistent(db)` → it throws and names that counter        → AC-12

## Commands
- [x] `pnpm test:e2e test/dataModel.e2e-spec.ts -t 'has the helper flag a reversal'` passes, then `psql -c "select count(*) from pg_constraint where conname='refunds_allocation_link_check'"` → 1 (the fault injection test always puts its CHECK back)        → AC-13
- [x] `grep -l "refund_integrity" prisma/schema/refund.prisma prisma/schema/paymentAttempt.prisma prisma/schema/creditNote.prisma prisma/schema/allocation.prisma` → all four files are listed (each model header names the new key, CHECK or trigger)        → AC-13
- [x] `psql -c "select tgname, tgrelid::regclass from pg_trigger where not tgisinternal order by 1"` → exactly `credit_notes_refund_succeeded` on `credit_notes` and `refunds_status_final` on `refunds`        → AC-13
- [x] `psql -c "select conname from pg_constraint where conname in ('refunds_allocation_link_check','payment_attempts_refunded_needs_succeeded_check','refunds_allocation_id_payment_id_invoice_id_fkey') order by 1"` → all three rows        → AC-13
- [x] `pnpm test:e2e test/dataModel.e2e-spec.ts -t 'refund integrity'` → all pass, including the trigger catalog check and the helper orphan check        → AC-13
- [x] `pnpm test:e2e test/dataModel.e2e-spec.ts -t 'Prisma client path'` → passes: the whole chain is created through `connect` and `assertCountersConsistent` stays clean        → AC-13
- [x] `SHADOW_DATABASE_URL=… pnpm db:drift` after the fifth migration → exit 0 (the new foreign key, index and unique key match the schema files)        → AC-1, AC-13
- [x] `docker compose up -d --wait && pnpm db:migrate:deploy` on an empty database → all 8 migrations apply, `\dt` shows 23 tables        → AC-1
- [x] `SHADOW_DATABASE_URL=postgresql://postgres:postgres@localhost:5432/app_shadow pnpm db:drift` (the shadow database must exist and be empty) → exit code 0, no SQL printed        → AC-1
- [x] `pnpm test:e2e test/dataModel.e2e-spec.ts` → 131 tests pass        → AC-1 to AC-12
- [x] `pnpm test:e2e` twice in a row, then `SELECT name FROM roles; SELECT gateway, enabled, weight FROM gateway_configs; SELECT gateway, status FROM gateway_health;` on `app_test` → 3 roles, stripe `true` 100, razorpay and cashfree `false` 0, all three healthy, the same three rows each time (the ids are new each run, because the reset empties the tables first)        → AC-10
- [x] `psql -c "select confdeltype::text||confupdtype::text, count(*) from pg_constraint where contype='f' group by 1"` → one row, `rr`, 31 foreign keys        → AC-11
- [x] `psql -c "select table_name, column_name, data_type from information_schema.columns where table_schema='public' and column_name like '%\_minor' and data_type <> 'bigint'"` → no rows        → AC-9
- [x] `psql -c "select table_name, column_name from information_schema.columns where table_schema='public' and data_type like 'timestamp%' and data_type <> 'timestamp with time zone' and table_name <> '_prisma_migrations'"` → no rows        → AC-9
- [x] `psql -c "select count(*) from pg_constraint where contype='c' and connamespace='public'::regnamespace"` → 34 CHECK constraints        → AC-3, AC-7
- [x] `pnpm typecheck && pnpm check && pnpm build && pnpm test` → all green        → build health

## Acceptance-criteria coverage
- AC-1 … covered by the three migration and drift steps, and the migration tests in `test/dataModel.e2e-spec.ts` (applies to a fresh empty database and diffs it) · AC-2 … covered by the allocation test · AC-3 … covered by the invoice counter tests and the CHECK count step · AC-4 … covered by the seven duplicate tests (six rejections and one accepted control) · AC-5 … covered by the `\d` steps and the live payment and in flight attempt tests · AC-6 … covered by the 17 composite key tests · AC-7 … covered by the 31 row CHECK tests, the test that every CHECK in the schema is covered, and the CHECK count step · AC-8 … covered by the relationship tests · AC-9 … covered by the two catalog queries and four column type tests · AC-10 … covered by the twice run step and the seed tests · AC-11 … covered by the foreign key catalog step and the delete and update tests · AC-13 … covered by the trigger, constraint and `refund integrity` steps, the two manual `ROLLBACK` steps and the Prisma smoke test step · AC-12 … covered by the manual counter step and the 9 counter tests (valid data passes, 7 drifted counters caught)
