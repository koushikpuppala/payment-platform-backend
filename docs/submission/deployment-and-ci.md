# Deployment and CI

## Run it in containers

The repository ships a multi stage [Dockerfile](../../Dockerfile) and a [docker-compose.yml](../../docker-compose.yml).

```bash
docker compose up -d --wait                 # PostgreSQL 17, Redis 7, Mailpit (fake inbox)
docker compose --profile app up --build --wait   # also the API in a container, on http://localhost:8080
docker compose --profile app exec -e SEED_DEMO_DATA=true -e SEED_DEMO_PASSWORD='ChangeMe-Demo-12' app node dist/seed.js
curl http://localhost:8080/api/health/ready     # database and Redis reachable
```

The frontend has its own Dockerfile and Compose file (see its README). It needs `BACKEND_URL` and `BACKEND_API_KEY`.

| Piece | What it does |
| --- | --- |
| `Dockerfile` | Pins the Node version on a mirror (no floating tag). Builds in one stage and copies only the built output, the production `node_modules` and the Prisma files into a small final stage. Runs as a non root user, under `tini`, with a `HEALTHCHECK` on `/api/health`. No npm, pnpm or compiler in the final image. |
| `docker/entrypoint.sh` | Applies pending migrations (`prisma migrate deploy`) and then starts the app. `RUN_MIGRATIONS=false` skips it when a deploy job migrates first. |
| `docker-compose.yml` | PostgreSQL, Redis (append only, no eviction, because queue data must survive a restart) and Mailpit, each with a health check. The `app` profile adds the API and waits for healthy dependencies. Ports bind to `127.0.0.1`, so nothing is exposed to the network by accident. |

## Production configuration

The app refuses to start in production unless the safety settings are right (`assertSafeForProduction`): `API_KEY` set, `ORIGIN` not `*`, `JWT_ACCESS_SECRET` at least 32 bytes and not the sample value, Sentry configured if enabled. Secrets come from the platform's secret store (environment variables), never from the image or the repository. `SWAGGER_ENABLED` defaults to off in production. Rate limits use the client address that the web server forwards, believed only when the request carries the valid service key.

**Rollout.** Build one image per commit. Run `prisma migrate deploy` as a deploy step (or let the entrypoint do it for a single instance), then roll the new image with the health check gating traffic. Migrations are written to be backward compatible (add, then backfill, then enforce, then remove in a later release), so the previous version keeps working while the new one rolls out and a rollback is just the previous image. Run two or more API instances behind a load balancer: the outbox worker claims rows with `FOR UPDATE SKIP LOCKED`, so several instances never run the same job twice.

**Backups and recovery.** Managed PostgreSQL with daily snapshots and point in time recovery, and a restore drill each quarter. Object storage with versioning for evidence files. Redis holds only caches and counters, so losing it costs speed, not data.

## CI pipeline

GitHub Actions, on every pull request ([.github/workflows](../../.github/workflows)). The same outline applies to the frontend repository.

![CI pipeline](diagrams/07-ci-pipeline.png)

| Job | Steps | Why |
| --- | --- | --- |
| Detect code changes | compare with the base branch | docs only pull requests skip the heavy jobs |
| Lint, types, build and unit tests | install, generate the Prisma client, Biome check, type check (source, specs and tests), build, unit tests, **check that `openapi.json` is up to date** | the API contract is committed, so a route change without the regenerated file fails |
| API tests (PostgreSQL and Redis) | start both services, apply migrations, **check the schema files match the migrations**, run the API tests | the money rules are proved against a real database, not a mock |
| Docker image builds | build the image, validate the Compose file | the documented way to run it keeps working |
| Dependency audit and secret scan | `pnpm audit --prod` (moderate and above fails), gitleaks over the files and over the commits the pull request adds | known vulnerable dependencies and committed secrets stop the merge |
| Conventional commit title | check the pull request title | the title decides the next version |
| CodeQL and dependency review | static analysis and a diff of dependency changes | extra security signal |
| Release (outline) | version, changelog and tag from the commit messages | the workflow file exists but only runs in the template repository this project was started from, so no release is cut here |
| Deploy (outline) | migrate, roll the new image, health check gates traffic | described under "Rollout"; there is no deploy workflow in this repository |

**Frontend contract check.** The frontend pipeline also checks that its committed `openapi.json` equals the backend's (the backend branch with the same name, else `master`) and that the generated types are current. A contract change is therefore two pull requests with one branch name, merged backend first.

**Known state of CI at the time of writing.** The lint, type, build, unit, API test and Docker jobs pass. The secret scan failed on sample values in test files (a made up idempotency key, a fake header value) that the generic API key rule reads as secrets. The fix (rewrite the one backend fixture, and a narrow allowlist for the frontend's test files) is in open pull requests that pass every job, so the scan goes green once they are merged. CodeQL and dependency review report failures that come from repository settings, not code ("code scanning is not enabled", "the dependency graph is disabled"): enabling those two features in the repository settings fixes them.
