# Payment Platform Backend

The NestJS API of the payment handling platform: one modular monolith that owns sign in, permissions, invoices, payments, gateway routing, webhooks and refunds. The Next.js server in `payment-platform-frontend` is its only client. Decisions live in [spec 0001](docs/specs/0001-payment-platform-stack/index.md), the plan in [docs/scope/scope.md](docs/scope/scope.md).

## Build approach

**Tracer Bullet**: prove one real invoice payment through every layer first, then thicken one segment at a time.

## Stack

- **Runtime**: TypeScript 6 (the Nest CLI does not support 7 yet), Node pinned in the Dockerfile, `TZ=UTC`
- **Framework**: NestJS 12 on Express, ESM only (relative imports end in `.js`)
- **Data**: PostgreSQL 17 through Prisma 7, Redis through `ioredis` (the cache fails open)
- **Planned by spec 0001**: BullMQ for queues, `nodemailer` with Mailpit (AWS SES in a demo), Argon2id passwords, and the `stripe`, `razorpay` and `cashfree-pg` SDKs only inside the gateway adapters. Money is `bigint` minor units plus a currency
- **Validation**: `class-validator` through a global `ValidationPipe`
- **Logging**: Winston, always on (console, plus daily rotating files unless `LOG_TO_FILE=false`). Audit log in `audit_logs` and an audit file, `AUDIT_LOG_ENABLED` turns it on or off. Sentry is optional (`ENABLE_SENTRY`)
- **Security**: Helmet, rate limiting (`@nestjs/throttler`), body size limit, strict CORS, API key guard (the Next to backend service credential), email and password sign in (access token guard, rotating refresh tokens, Argon2id, spec 0005), production safety checks
- **Tooling**: Biome, Vitest and Supertest, Docker Compose for local services
- **Package manager**: pnpm 12, `savePrefix: '~'` in `pnpm-workspace.yaml`, `packageManager` pinned in `package.json`

## Commands

```bash
pnpm install
cp .env.example .env                  # first time only
docker compose up -d --wait           # local PostgreSQL, Redis and Mailpit (inbox on :8025)
pnpm db:generate                      # build the Prisma client: after install and after schema edits
pnpm db:migrate:dev --name <change>   # create and apply a migration
pnpm db:drift                         # needs SHADOW_DATABASE_URL: fail if the schema files differ from the migrations
pnpm start:dev                        # watch mode on PORT (8080 by default)
pnpm build
pnpm test                             # unit tests, *.spec.ts beside the code
pnpm test:e2e                         # test/*.e2e-spec.ts, needs the services and migrations, runs on the app_test database
pnpm check                            # biome check (lint and format)
pnpm typecheck                        # tsc --noEmit over src, specs and tests

# Docker image (listens on 8080, applies migrations on start)
docker build -t payment-platform-backend . && docker run -p 8080:8080 -e API_KEY=... -e ORIGIN=... -e DATABASE_URL=... -e REDIS_URL=... payment-platform-backend
```

CI runs the Biome check, the type check, build, unit and API tests, a Docker build, a dependency audit and a secret scan on every pull request. PR titles follow Conventional Commits.

## Folder map

| Folder                            | Holds                                                                                    |
| --------------------------------- | ---------------------------------------------------------------------------------------- |
| `src/main.ts`, `src/bootstrap.ts` | start the app, and `configureApp` (everything a request passes through, shared with e2e) |
| `src/config`                      | `Configuration`: every environment setting, typed                                        |
| `src/database`, `src/redis`       | the Prisma client as a provider, the Redis client and `CacheService`                     |
| `src/modules`                     | one folder per feature: controller, service, module, `dto/`. `auditLog` is the example   |
| `src/common`                      | shared request plumbing, with the request flow (see its AGENTS.md)                       |
| `src/types`                       | every shared type                                                                        |
| `prisma/`, `docker/`, `test/`     | schema and migrations, the container entrypoint, API tests                               |

## Add a feature

1. Add `prisma/schema/<thing>.prisma` (copy `auditLog.prisma`), then `pnpm db:migrate:dev --name add_<thing>`.
2. Add `src/modules/<thing>` (controller, service, module, `dto/`, shaped like `src/modules/auditLog`) and import the module in `src/app.module.ts`.
3. Cache lists with `CacheService.remember` and call `invalidate` after every write. Never cache payment, attempt or invoice balance reads (spec 0001, rule 14).
4. Add `*.spec.ts` beside the service and an `*.e2e-spec.ts` in `test/`.

## Rules

- Biome formats: tabs, single quotes, no semicolons, 100 columns, trailing commas. Run `pnpm check` before committing.
- File names are camelCase, with the Nest suffix after a dot (`apiKey.guard.ts`, `createNote.dto.ts`, `requestContext.ts`). Biome enforces it (`useFilenamingConvention`); the `.e2e-spec.ts` test suffix is exempt.
- Never use `any`. Prefer small single purpose modules and classes (SOLID).
- Use arrow functions (`const x = () => {}`), not the `function` keyword (Biome plugin `no-function-declaration`). Class methods are fine.
- Declare shared types in `src/types` and import them with `import type` (Biome plugin `no-local-type-declaration`; exempt: tests, `src/types`, generated code). DTO classes are fine where they are.
- Routes sit under `/api`, feature routes are versioned (`/api/v1/...`). `GET /api/health` stays unversioned, cheap and free of dependencies, because the Docker `HEALTHCHECK` calls it. Database and Redis checks belong in `/api/health/ready`.
- Read settings only through `Configuration`, and add each new one to `.env.example`.
- Controllers stay thin. Business logic and database access live in the service. Validate every body and query with a DTO class. Keep Biome `useImportType` off: Nest dependency injection needs value imports.
- Never log raw requests, headers or tokens. Log through `LoggerService`, never `console.log`.
- Every change to data goes through `AuditLogService`, so it is audited in the same transaction. Do not write to `audit_logs` any other way. Spec 0001 (rule 11) adds a call that writes one or many audit rows inside the caller's transaction, for security and payment events. Use that call rather than a direct write.
- Money is a `bigint` in minor units (paise, cents) with a currency code (INR or USD). Never use floating point on money. The API sends plain integers through one `toMoney()` mapper, and JSON columns, queue data, logs and audit rows hold money as a decimal string.
- Services open their own `db.$transaction`, lock rows with `SELECT ... FOR NO KEY UPDATE` in the fixed order invoice, payment, allocation, attempt, refund before they change any money counter (never change a unique key column inside one, see `prisma/AGENTS.md`), and make no network, Redis or email call inside a transaction. Use the outbox for side effects. The counters, their formulas and the `assertCountersConsistent` test helper are in `prisma/AGENTS.md`; every money feature's tests call that helper.
- Gateway SDKs (`stripe`, `razorpay`, `cashfree-pg`) are imported only inside `src/modules/gateways/adapters/<provider>/`. Biome's `noRestrictedImports` enforces it, with an override for that folder in `biome.json`. Gateway keys live in environment variables, never in the database or an API response.
- Tests never call a real gateway. Use the fake adapters, and sign webhook test payloads with the real algorithm and a test secret.
- New settings for logging, audit or security follow the existing ones in `Configuration` and `.env.example`. A route that must stay open and unlimited (like health) uses `@Public()` and `@SkipThrottle()`.
- Schema, migrations and the generated client follow `prisma/AGENTS.md`.
- The API follows the contract in [spec 0003](docs/specs/0003-api-contract-conventions/index.md): see "API conventions" below.
- Tests live beside the source (`*.spec.ts`), API tests in `test/`. Secrets live in `.env*` files, never commit or print them.
- The Dockerfile installs `pnpm@12.26.0`, which must stay equal to `packageManager`.
- Commit messages and PR titles follow Conventional Commits, because they decide the next release (`release.config.mjs`). Never edit `CHANGELOG.md` or the `package.json` version by hand: the release commit owns them.

## API conventions

The OpenAPI document is the contract with the frontend. `openapi.json` at the root is generated from the code and committed.

- **Regenerate** with `pnpm openapi:generate` after any change to a route, DTO or error code, and commit the result. CI fails when the committed file is out of date, and the contract e2e test compares it byte for byte. It needs no database or Redis. Never edit it by hand.
- **Document every route.** Describe each DTO field with an explicit `@ApiProperty` (the Nest CLI plugin is not used), and each controller with `@ApiTags`, `@ApiEnvelope(Dto)` or `@ApiPaginatedEnvelope(Dto)` and `@ApiStandardErrors()` (`{ public, unthrottled }` for health style routes). Use `ApiUuid`, `ApiDateTime` and `ApiMoney` for ids, timestamps and money.
- **Errors.** Throw `AppException('CODE', 'message')` for a refusal that has a code. Every code and its status live in `ERROR_CODES` (`src/common/errors/errorCodes.ts`); add a domain code there in the same pull request as the route that throws it. Never type a status next to a code.
- **Lists.** Query DTOs extend `PageQueryDto` (or `DateRangeQueryDto`), add a `sort` checked against `withDescending([...])`, and the service uses `toOrderBy(sort, default)` so `id` is always the tie breaker. `limit` above 100 is refused with 400, never clamped. `from` is inclusive, `to` is exclusive.
- **Money** leaves the API only as `{ amount, currency }` through `toMoney()`. **Ids** are UUID strings, **timestamps** are ISO 8601 UTC with a `Z`.
- **Idempotency.** A route that moves money (create payment, retry with a new attempt, create refund) uses `@IdempotentRoute()` and reads the key with `@IdempotencyKey()`. The guard runs before the body is validated.
- **Versioning.** Adding an optional response field, a route or an error code stays in `/api/v1`. Removing or renaming a field, changing a type or meaning, adding a required request field, or tightening validation on existing input needs `/api/v2`. Code that switches on `ErrorCode` keeps a `default` branch.
- **Paired pull requests.** A contract change is a backend pull request plus a frontend pull request with the same branch name. Merge the backend first, then run `pnpm api:sync` in the frontend and merge it right after.
- **Swagger page** at `/api/docs` (document at `/api/docs/openapi.json`) when `SWAGGER_ENABLED` is true: on outside production, off in production. It is mounted as raw Express routes, so it skips the API key and the rate limit, and gets its own relaxed Content Security Policy (see `src/bootstrap.ts`).

## Gotchas

- pnpm refuses releases younger than a day (`minimumReleaseAge`). Do not add `minimumReleaseAgeExclude` entries: wait a day or pin the previous version.
- `pnpm-workspace.yaml` holds an `overrides` floor for a vulnerable transitive package (`effect`, pulled in by Prisma). Add an entry when `pnpm audit` flags a transitive package, and drop it once the parent depends on the fixed version.
- With `NODE_ENV=production` (the Docker image) the app refuses to start unless `API_KEY` is set and `ORIGIN` is not `*`. Never relax `assertSafeForProduction` to make a deploy pass: set the values.
- `LOG_TO_FILE=true` needs a writable `LOG_DIR` (the Dockerfile makes `/app/logs`). In a read only container set `LOG_TO_FILE=false`: logs and audit lines then go to the console only.
- Rate limits count the client address the Next server forwards in `x-forwarded-for`, and believe it only when the request carries the valid service key (`createTrustedContextMiddleware`). Leave `TRUST_PROXY` unset: Express would believe the header from any caller. A deployment with no proxy in front of Next shares one address across all customers, so the sign in limits are shared too. Every per address limit counts `rateLimitKey(ip)` (`src/common/utils/rateLimitKey.ts`): an IPv4 address as it is, an IPv4 mapped IPv6 address as its IPv4, any other IPv6 address as its /64 network, because one household owns a whole /64 and could otherwise rotate through addresses to dodge a limit.
- `pnpm db:seed` must run once on every new database (local, staging, production): register needs the `customer` role, which is reference data and not a migration. The test helper `resetDatabase` seeds it for the API tests.
- Every route needs a signed in user unless it is marked `@Public()` (no key, no user) or `@AllowAnonymous()` (key, no user). API tests send a bearer: use `createSession` and `withBearer` from `test/helpers/signIn.ts` (they build the session through the services, so a test never meets the sign in rate limit), and `TestClock` to move time.
- `ioredis` is ESM only: `import { Redis } from 'ioredis'`, not a default import.
- `pnpm test:e2e` runs on a separate `app_test` database (`test/testDatabase.ts`) and empties its tables, so it never touches the development data.
- `.github/workflows/release.yml` only runs in `koushikpuppala/nestjs-template`, so no release is cut from this repo. Keep the Conventional Commit format anyway, and do not edit `CHANGELOG.md` or the version by hand.

## Agent skills

- [stripe-best-practices](.claude/skills/stripe-best-practices/): `stripe/ai`, Stripe API choice, webhooks and key handling (load for the Stripe adapter)
- [prisma-client-api](.claude/skills/prisma-client-api/): `prisma/skills`, Prisma Client queries, filters and `$transaction`
- [prisma-cli](.claude/skills/prisma-cli/): `prisma/skills`, Prisma 7 CLI, migrations and generate
- [prisma-upgrade-v7](.claude/skills/prisma-upgrade-v7/): `prisma/skills`, Prisma 7 driver adapter and generator changes
- [amazon-ses](.claude/skills/amazon-ses/): `aws/agent-toolkit-for-aws`, SES sending setup (load for the email module)
- [nestjs-production](.claude/skills/nestjs-production/): `nestjs/agent-skills`, production setup: config, logs, health, throttling, OpenAPI, shutdown
- [openapi-swagger-nestjs](.claude/skills/openapi-swagger-nestjs/): `davidcastagnetoa/skills`, `@nestjs/swagger` decorators and the OpenAPI contract
- Sign in skills installed for spec 0005 and not yet listed one by one: run `/sync`. They were not read when the spec was written, and where one disagrees with spec 0005 the spec wins (`nestjs-auth` and `email-and-password-best-practices` teach libraries this project did not choose)

## Specs

Stored in `docs/specs/NNNN-title/index.md`, with the reasoning in `rationale.md`. The feature plan is `docs/scope/scope.md`.

## Context files

- [src/common/AGENTS.md](src/common/AGENTS.md) (shared request plumbing and the request flow: context, decorators, filters, guards, interceptors, logger, middlewares, service, storage, utils)
- [src/modules/auth/AGENTS.md](src/modules/auth/AGENTS.md) (sign in: register, login, refresh, logout, the guard, token and session rules, the rate limits)
- [prisma/AGENTS.md](prisma/AGENTS.md) (schema files, model conventions, migrations, seed and the generated client)

## NestJS

This app's version of NestJS is likely newer than what you know. https://docs.nestjs.com/llms.txt indexes its documentation, with a markdown page per chapter.

The official NestJS agent skills are installed with `npx @nestjs/skills add --agent all`, which also updates them: the mistakes agents make in Nest apps, with recipes checked on the released packages. An agent loads a skill when a task matches it.

Nest has first-party packages for these, so check them before adding another library or writing your own:

- Databases: [`@nestjs/typeorm`](https://docs.nestjs.com/data/typeorm.md), [`@nestjs/drizzle`](https://docs.nestjs.com/data/drizzle.md), [`@nestjs/mongoose`](https://docs.nestjs.com/data/mongodb.md), [`@nestjs/sequelize`](https://docs.nestjs.com/data/sequelize.md).
- OpenAPI: [`@nestjs/swagger`](https://docs.nestjs.com/openapi/introduction.md). GraphQL: [`@nestjs/graphql`](https://docs.nestjs.com/graphql/quick-start.md). WebSockets: [`@nestjs/websockets`](https://docs.nestjs.com/websockets/gateways.md). Microservices: [`@nestjs/microservices`](https://docs.nestjs.com/microservices/basics.md).
- Sign-in: [`@nestjs/authentication`](https://docs.nestjs.com/security/authentication.md). Permissions: [`@nestjs/authorization`](https://docs.nestjs.com/security/authorization.md). Rate limiting: [`@nestjs/throttler`](https://docs.nestjs.com/security/rate-limiting.md).
- Configuration: [`@nestjs/config`](https://docs.nestjs.com/application/configuration.md). Caching: [`@nestjs/cache-manager`](https://docs.nestjs.com/data/caching.md). Health checks: [`@nestjs/terminus`](https://docs.nestjs.com/reliability/terminus.md). Events inside the app: [`@nestjs/event-emitter`](https://docs.nestjs.com/application/events.md).
- Email: [`@nestjs/mail`](https://docs.nestjs.com/application/mail.md). Files, S3 included: [`@nestjs/storage`](https://docs.nestjs.com/application/file-storage.md). Translations: [`@nestjs/i18n`](https://docs.nestjs.com/application/i18n.md).
- Retries, timeouts and circuit breakers: [`@nestjs/resilience`](https://docs.nestjs.com/reliability/resilience.md).
- Idempotency keys: [`@nestjs/idempotency`](https://docs.nestjs.com/reliability/idempotency.md). Transactional outbox: [`@nestjs/outbox`](https://docs.nestjs.com/reliability/outbox.md). Sending and receiving webhooks: [`@nestjs/webhooks`](https://docs.nestjs.com/http/webhooks.md).
- Queues: [`@nestjs/bullmq`](https://docs.nestjs.com/application/queues.md). Scheduled jobs: [`@nestjs/schedule`](https://docs.nestjs.com/application/task-scheduling.md).
- Running a scheduled job on one instance, and locks: [`@nestjs/locks`](https://docs.nestjs.com/reliability/locks.md). Processes that take days: [`@nestjs/workflows`](https://docs.nestjs.com/reliability/workflows.md).
- Language models, tools and agents: [`@nestjs/ai`](https://docs.nestjs.com/ai/overview.md). MCP servers: [`@nestjs/mcp`](https://docs.nestjs.com/mcp/overview.md).

Validation works with Zod, Valibot, ArkType or any other Standard Schema library, with no classes or decorator metadata: `StandardSchemaValidationPipe` with `@Body({ schema })` or `@Param('id', { schema })` (https://docs.nestjs.com/application/validation.md). `class-validator` still works, through `ValidationPipe`.

`NodeAdapter` from `@nestjs/platform-node` is the fastest HTTP adapter, ahead of Fastify (https://docs.nestjs.com/http/performance.md).

A route handler can return a web `Response`, a `ReadableStream` or an async generator, and Nest streams it as it's produced (https://docs.nestjs.com/http/streaming-responses.md).

Nest's packages are ESM only, and this project is ESM too: relative imports end in `.js`, `__dirname` doesn't exist (use `import.meta.dirname`), and tests run on Vitest, so mocks are `vi.fn()`, not `jest.fn()`.

In this project, see the folder map and request flow above. Vitest runs the tests (`pnpm test`, `pnpm test:e2e`).

When a task says how to test, follow it. When it says nothing, cover the behaviour you change with focused tests rather than adding broad e2e suites.
