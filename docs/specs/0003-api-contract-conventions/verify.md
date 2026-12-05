# Verify: API contract and conventions · spec 0003 · updated 2026-12-05
_Steps derived from spec 0003 acceptance criteria. `/check verify` runs these; `/test` locks the durable ones._

## UI / manual
- [x] Start the backend (`pnpm start:dev`), open `http://localhost:8080/api/docs` → Swagger page loads with Audit logs and Health tags, no API key asked → AC-1
- [x] Set `API_KEY=x`, restart, open `/api/docs` and `/api/docs/openapi.json` → still load; `GET /api/v1/audit-logs` without the key → 401 with `code: UNAUTHORIZED` → AC-1, AC-4
- [x] Set `SWAGGER_ENABLED=false`, restart → both docs routes return 404 → AC-1
- [x] Run with `NODE_ENV=production` and no `SWAGGER_ENABLED` (with `API_KEY` and `ORIGIN` set) → docs return 404; set it to `true` → docs load and the log shows the production warning → AC-1
- [x] `GET /api/v1/audit-logs?limit=500` → 400, `code: VALIDATION_FAILED`, `errors[0].field = limit` → AC-4, AC-5
- [x] `GET /api/v1/audit-logs?page=999` → 200, `result: []`, `pagination.total` is the real total, `totalPages` at least 1 → AC-5
- [x] `GET /api/v1/audit-logs?from=2026-12-02T00:00:00Z&to=2026-12-01T00:00:00Z` → 400 on field `to` → AC-5
- [x] `GET /api/v1/audit-logs?from=2026-12-01T05:30:00%2B05:30` → 200 (a raw `+` would be read as a space, so it must be `%2B`) → AC-5
- [x] `GET /api/v1/audit-logs?sort=password` → 400 on field `sort`; `?sort=-entity` → 200 → AC-5
- [x] With `THROTTLE_LIMIT=2`, call a route 3 times → third is 429 `RATE_LIMITED` with a plain `Retry-After` header and no `Retry-After-write` → AC-4
- [x] Stop the database, `GET /api/health/ready` → 503 `SERVICE_UNAVAILABLE` with `Retry-After`, fixed message text → AC-4
- [x] Frontend: with the backend running, call `listAuditLogs()` from a server component or a scratch route → rows and pagination come back; stop the backend and call again → `{ ok: false, code: 'NETWORK_ERROR' }` → AC-8

## Commands
- [x] `pnpm openapi:generate` twice in the backend with `docker compose down` first → both runs succeed and `cmp` shows identical bytes → AC-2
- [x] `git status --short openapi.json` after a fresh `pnpm openapi:generate` → no change from the committed file → AC-2, AC-9
- [x] `pnpm check && pnpm typecheck && pnpm test && pnpm test:e2e` in the backend → all green → AC-11
- [x] `pnpm check && pnpm typecheck && pnpm test && pnpm build` in the frontend → all green → AC-8
- [x] `cmp payment-platform-backend/openapi.json payment-platform-frontend/openapi.json` → identical → AC-9
- [x] `pnpm api:generate` in the frontend, then `git diff --exit-code src/types/openapi.generated.ts` → no diff → AC-9
- [ ] Change a DTO field in the backend without regenerating, open a pull request → the `OpenAPI document is up to date` step fails → AC-9
- [ ] Change the frontend `openapi.json` by hand, open a pull request (needs `BACKEND_REPO_READ_TOKEN`) → the `openapi.json matches the backend's` step fails; a pull request from a branch with the same name in both repos compares against that backend branch → AC-9
- [x] `grep -c "number" openapi.json` for money fields → `Money.amount` is `integer` / `int64`, no `"type": "number"` anywhere → AC-7
- [x] Review: `AGENTS.md` in both repos has the versioning rule (new route version for breaking changes, `default` branch on `ErrorCode`) → AC-10

## Acceptance-criteria coverage
- AC-1 … Swagger steps and `test/contract.e2e-spec.ts` · AC-2 … generate twice (also with no network) and the byte for byte e2e test · AC-3 … `contract.e2e-spec.ts` shared schemas and standard errors · AC-4 … error body steps and e2e error tests · AC-5 … list steps, `dateRangeQuery.dto.spec.ts`, `pagination.service.spec.ts` · AC-6 … `idempotencyKey.guard.spec.ts` and the idempotency e2e tests (no payment route yet) · AC-7 … `money.spec.ts`, Money schema check · AC-8 … frontend `apiCall.test.ts`, `apiClient.test.ts`, `listAuditLogs.test.ts` · AC-9 … CI steps (not yet run on a real pull request) · AC-10 … review of both `AGENTS.md` files · AC-11 … `test/contract.e2e-spec.ts`

## Last run (/check verify, 2026-12-05, second run)
- Re-ran everything except the two CI steps from scratch: backend `pnpm check`, `typecheck`, `test` (90 passed), `test:e2e` (177 passed); frontend `check`, `typecheck`, `test`, `build` all green.
- Generator run twice inside an empty network namespace (`unshare -rn`, so no database, Redis or network): identical bytes, and identical to the file on disk. Frontend copy identical to the backend's; `pnpm api:generate` twice gives an identical types file (that file is not committed yet, so "no diff from committed" was shown by running it twice).
- Live backend plus extra instances (API key, `SWAGGER_ENABLED=false`, production with and without the flag, `THROTTLE_LIMIT=2`, unreachable database). Swagger UI opened in Edge: Health and Audit logs tags, no console warnings or errors.
- Frontend `listAuditLogs()` from a scratch test (removed afterwards): `{ ok: true, result: [], pagination }` against the live backend, `{ ok: false, code: 'NETWORK_ERROR' }` when unreachable. The audit table is empty, so no rows came back.
- Notes: `/api/docs/openapi.json` is served as compact JSON, the file on disk is tab indented; they are deep equal. The 415 case has no real route to hit (no POST route exists yet), so it is covered by the e2e test only.
- Still open: the two CI steps need a real pull request with the `BACKEND_REPO_READ_TOKEN` secret. The backend drift check also only works once `openapi.json` is committed (`git diff` ignores untracked files).

## Third run (/check verify, 2026-12-05, after /test)
- No application code changed since the second run (only new tests and scope ticks), so the live probes were not repeated. After the new tests: backend 150 unit and 177 e2e tests, frontend 52 tests, `check` and `typecheck` green in both repos.
- The CI shell logic was re checked in throwaway repos: a clean `openapi.json` passes, a drifted one fails, a hand edited frontend copy fails, the same name backend branch is chosen when it exists, the default branch otherwise, and a hostile branch name ran nothing.
- Still open: no pull request exists and the branches are not pushed, so the two CI steps have not run on real CI. They stay unticked.

## Fourth run (/check verify, 2026-12-05, first real pull requests)
- Backend pull request 1: the `OpenAPI document is up to date` step ran on real CI and passed (the job `Lint, types, build and unit tests` and `API tests` are green too). The failing case (a changed DTO without regenerating) was only shown locally, so that step stays unticked.
- Frontend pull request 1: the job stopped at `Check out the backend` ("Not Found"), because the secret `BACKEND_REPO_READ_TOKEN` does not exist yet. So `openapi.json matches the backend's` and the generated types check were skipped, not run.
- CodeQL and `Review dependency changes` fail in both repos because code scanning and the dependency graph are not enabled in the repository settings (not caused by this change).

## Fifth run (/check verify, 2026-12-05, after the deploy key)
- Frontend pull request 1, on real CI: `Check out the backend`, `Use the backend branch with the same name`, `openapi.json matches the backend's` and `Generated API types are up to date` all pass, and so do type check, build and unit tests.
- The first attempt failed on the type check, because CI checks the backend out into `backend/` and `tsconfig.json` picked its source up. Fixed by excluding `backend` in `tsconfig.json` and `biome.json`.
- Only the passing case of both CI steps has run on real CI. The failing cases (a drifted `openapi.json`) were shown in throwaway repos, so those two lines stay unticked.
- CodeQL and `Review dependency changes` still fail: both repos are private and need GitHub Advanced Security for them.

## Sixth run (/check verify, 2026-12-05, after both pull requests were green)
- Re ran everything: backend `check`, `typecheck`, `test` (150), `test:e2e` (177); frontend `check`, `typecheck`, `test` (52), `build`. Offline generator twice: identical bytes, equal to the committed `openapi.json`. Frontend copy equals the backend's, and `api:generate` gives no diff against the committed types.
- Live backend plus API key, `SWAGGER_ENABLED=false`, production (default and `true`), `THROTTLE_LIMIT=2` and unreachable database instances: all AC-1, AC-4 and AC-5 probes matched the spec. Swagger opened in Edge with no console warnings. The frontend loader gave `ok: true` against the live backend and `NETWORK_ERROR` when unreachable.
- Real CI on both pull requests: the backend `OpenAPI document is up to date` step and the frontend `openapi.json matches the backend's` and generated types steps pass.
- Verdict PASS. The failing case of both CI steps (a drifted `openapi.json`) was shown in throwaway repos with the same shell lines (exit 1), not on a real pull request, so those two lines stay unticked.
- CodeQL and `Review dependency changes` fail in both repos because both are private without GitHub Advanced Security. Not part of this contract.
