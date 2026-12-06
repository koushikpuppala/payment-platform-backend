# NestJS Template

A small NestJS API that shows how this project is organised, with a complete working example (Notes). Click **Use this template** on GitHub to start your own copy.

It pairs with [nextjs-template](https://github.com/koushikpuppala/nextjs-template), which has a page for the Notes example.

## What is included

- NestJS 12 (Express, ESM), routes under `/api/v1`
- PostgreSQL with Prisma 7 (schema, migration and seed included)
- Redis cache with versioned invalidation (never breaks a request if Redis is down)
- One response shape for success and errors, request ids
- Winston logging, always on: console plus daily rotating files, with secrets redacted
- An audit log (who changed what, with the data before and after) with an on and off switch
- Security: rate limiting, strict headers (Helmet), request size limit, strict CORS, an API key guard, and checks that stop an unsafe production start
- Optional Sentry error reporting, off by default
- DTO validation, a file storage example
- Health endpoints: liveness and readiness
- Biome, Vitest and Supertest (unit tests and API tests against real PostgreSQL and Redis)
- A Dockerfile that applies migrations on start, and GitHub Actions for tests, CodeQL and more
- `AGENTS.md` for AI coding tools, with `CLAUDE.md` pointing to it

## Getting started

You need Node, pnpm and Docker.

```bash
pnpm install
cp .env.example .env
docker compose up -d --wait         # PostgreSQL and Redis
pnpm db:generate                    # builds the Prisma client
pnpm db:migrate:dev                 # creates the tables
pnpm db:seed                        # optional: three example notes
pnpm start:dev
```

Try it:

```bash
curl http://localhost:8080/api/health/ready
curl -X POST http://localhost:8080/api/v1/notes -H 'content-type: application/json' -d '{"title":"Hello"}'
curl http://localhost:8080/api/v1/notes
```

## The Notes example

| Method and path                             | Does                                          |
| ------------------------------------------- | --------------------------------------------- |
| `GET /api/v1/notes?page=1&limit=20&search=` | list, newest first, paged, cached in Redis    |
| `GET /api/v1/notes/:id`                     | one note, 404 if missing                      |
| `POST /api/v1/notes`                        | create (`title` required, `content` optional) |
| `PATCH /api/v1/notes/:id`                   | change the title or content                   |
| `DELETE /api/v1/notes/:id`                  | delete                                        |
| `GET /api/health`                           | liveness (no dependencies)                    |
| `GET /api/health/ready`                     | readiness (checks PostgreSQL and Redis)       |

Every response has the same shape:

```json
{
	"message": "Notes fetched successfully.",
	"statusCode": 200,
	"timestamp": "2026-12-03T12:00:00.000Z",
	"endpoint": "GET /api/v1/notes",
	"requestId": "V1StGXR8_Z5jdHi6B-myT",
	"result": [{ "id": "…", "title": "Hello", "content": null }],
	"count": 1,
	"pagination": { "page": 1, "limit": 20, "total": 1, "totalPages": 1 }
}
```

Errors keep the same shape with `"error": true` and a `message` that says what was wrong.

## How the code is organised

```
src/
  main.ts, bootstrap.ts     start the app / set up everything a request passes through
  app.module.ts             root module
  config/                   every environment setting, typed
  database/                 Prisma client as a Nest provider
  redis/                    Redis client and the cache
  modules/                  one folder per feature (notes, health)
  types/                    every shared type
  common/
    context/                the request id, available anywhere during a request
    decorators/             @Message, @Public, @ReqContext
    filters/                turns every error into the standard response
    guards/                 API key check
    interceptors/           wraps results in the standard response, logs requests
    logger/                 one logger for the whole app
    middlewares/            request id, request context
    service/                shared services (paging)
    storage/                file storage example
    utils/                  small pure helpers
prisma/                     schema.prisma (generator, connection), schema/ (one file per model), migrations, seed
test/                       API tests
```

Read `src/modules/notes` first: it is the smallest complete feature (controller → service → Prisma + Redis).

## Logging

The logger is always on. It is built on [Winston](https://github.com/winstonjs/winston) and also handles Nest's own messages.

- **Console:** readable lines in development, one JSON object per line in production.
- **Files:** unless `LOG_TO_FILE=false`, daily rotating files go to `LOG_DIR` (default `logs/`): `application-DATE.log` (everything, kept 30 days), `error-DATE.log` (errors, 30 days) and `audit-DATE.log` (the audit log, 90 days). Files rotate at 20 MB.
- **Every line** carries the request id (also sent back as the `X-Request-Id` header), and secrets in the extra data are replaced with `[REDACTED]`.
- **Read only containers:** set `LOG_TO_FILE=false`. Logs and audit lines then go to the console only (audit lines are tagged `"channel":"audit"`).

```ts
logger.info('Note saved', 'NotesService', { noteId })
logger.error('Could not save', error, 'NotesService')
```

## Audit log

Every create, update and delete of a note is recorded: who, what, when, from where, and the data **before and after**. Two places get it, controlled by one switch:

| Setting                            | Effect                                                                                                                                                                            |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AUDIT_LOG_ENABLED=true` (default) | each change is saved to the `audit_logs` table **in the same transaction** as the change (both are saved or neither is), and a line is written to the audit file after the commit |
| `AUDIT_LOG_ENABLED=false`          | changes still work, but no rows and no lines are written. Old rows stay readable                                                                                                  |

Read it with `GET /api/v1/audit-logs?entity=note&entityId=…&action=UPDATE&requestId=…&page=1&limit=20`. The `actor` is `api-key` when the API key guard let the request in, and `anonymous` when no key is configured. Replace it with your real user id once you add authentication, and restrict who may read the audit log.

To audit your own feature, wrap its writes the way `NotesService` does:

```ts
await this.auditLog.recordChange(
	tx => tx.thing.create({ data }),
	created => ({ action: 'CREATE', entity: 'thing', entityId: created.id, newData: created }),
)
```

## Security

| Protection            | What it does                                                                                                                                                                                                 | Setting                                                      |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------ |
| Rate limiting         | per client IP per minute: 100 requests, and 30 for POST, PATCH and DELETE. Answers `429` with `Retry-After`. Health routes are exempt. It runs before the API key check, so guessing keys is slowed down too | `THROTTLE_ENABLED`, `THROTTLE_LIMIT`, `THROTTLE_WRITE_LIMIT` |
| API key guard         | every route except `@Public()` ones needs `x-api-key`, compared in constant time                                                                                                                             | `API_KEY`                                                    |
| Strict headers        | Helmet with a policy that allows nothing but JSON, no `x-powered-by`, `no-referrer`, and HSTS in production                                                                                                  | none                                                         |
| Request limits        | JSON body size limit (`413` as JSON), broken JSON answers `400` as JSON, flat query strings only (no nested objects), unknown fields rejected                                                                | `BODY_LIMIT`                                                 |
| Strict CORS           | only the listed origins, only the headers and methods the API uses                                                                                                                                           | `ORIGIN`                                                     |
| Safe production start | with `NODE_ENV=production` the app **refuses to start** if `API_KEY` is empty, `ORIGIN` is `*`, or Sentry is on without a DSN                                                                                | none                                                         |
| Secrets out of logs   | `redact` hides passwords, tokens, cookies and API keys in logs, audit lines and Sentry events                                                                                                                | none                                                         |
| Error reporting       | optional Sentry, with the same scrubbing. Off by default                                                                                                                                                     | `ENABLE_SENTRY`, `SENTRY_DSN`                                |

Rate limits count the client address that the Next server forwards (`x-forwarded-for`, believed only with the valid `API_KEY`). Leave `TRUST_PROXY` empty.

The API key guard is a placeholder. For real users, replace it with authentication (sessions, JWT or OAuth) and keep the guard's job of recording the `actor`.

## Add your own feature

1. Add a model in its own file, `prisma/schema/thing.prisma` (copy `note.prisma`), then run `pnpm db:migrate:dev --name add_thing`.
2. Copy `src/modules/notes` to `src/modules/thing` and rename things.
3. Import the new module in `src/app.module.ts`.
4. Add tests beside the service and in `test/`.

## Scripts

| Script                                      | Does                                                                           |
| ------------------------------------------- | ------------------------------------------------------------------------------ |
| `pnpm start:dev`                            | run in watch mode                                                              |
| `pnpm build` / `pnpm start:prod`            | compile to `dist/` and run it                                                  |
| `pnpm test`                                 | unit tests                                                                     |
| `pnpm test:e2e`                             | API tests (needs `docker compose up -d --wait` and migrations)                 |
| `pnpm check` / `pnpm lint:fix`              | lint and format                                                                |
| `pnpm db:generate`                          | build the Prisma client (after install and schema changes)                     |
| `pnpm db:migrate:dev` / `db:migrate:deploy` | create and apply migrations / apply them in production                         |
| `pnpm db:seed` / `db:studio`                | the three roles and gateway rows (run once per database) / browse the database |

## Settings

Everything comes from environment variables, listed with comments in `.env.example`. The ones you will touch first:

| Variable                                                                                           | Meaning                                                                                                               |
| -------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `API_KEY`                                                                                          | needed for every route except health. **Required in production**                                                      |
| `JWT_ACCESS_SECRET`                                                                                | signs the 15 minute access token. **Required everywhere**, 32 bytes or more in production (`openssl rand -base64 48`) |
| `ACCESS_TOKEN_TTL_SECONDS`, `SESSION_IDLE_DAYS`, `SESSION_MAX_DAYS`, `REFRESH_REUSE_GRACE_SECONDS` | sign in timing (defaults 900, 7, 30, 10)                                                                              |
| `ORIGIN`                                                                                           | websites allowed to call the API. Not `*` in production                                                               |
| `LOG_TO_FILE`, `LOG_DIR`, `LOG_LEVEL`                                                              | log files on or off, where they go, how much is logged                                                                |
| `AUDIT_LOG_ENABLED`                                                                                | audit log on or off                                                                                                   |
| `THROTTLE_ENABLED`, `THROTTLE_LIMIT`, `THROTTLE_WRITE_LIMIT`                                       | rate limiting                                                                                                         |
| `BODY_LIMIT`                                                                                       | largest JSON body (default `100kb`)                                                                                   |
| `ENABLE_SENTRY`, `SENTRY_DSN`                                                                      | error reporting                                                                                                       |

## Docker

```bash
docker build -t nestjs-template .
docker run -p 8080:8080 \
  -e API_KEY=change-me -e JWT_ACCESS_SECRET=$(openssl rand -base64 48) -e ORIGIN=https://app.example.com \
  -e DATABASE_URL=postgresql://… -e REDIS_URL=redis://… nestjs-template
```

The image runs in production mode, so `API_KEY` is required and `ORIGIN` must not be `*`: the container exits with a clear message otherwise. It runs `prisma migrate deploy` before it starts (set `RUN_MIGRATIONS=false` to skip that) and writes rotating logs to `/app/logs` (mount a volume there to keep them, or set `LOG_TO_FILE=false`).

## Releases

Releases are automatic. Every merge to `master` runs [semantic-release](https://semantic-release.gitbook.io), which reads the commit messages and picks the next version:

| Commit or PR title                                          | Release                                                        |
| ----------------------------------------------------------- | -------------------------------------------------------------- |
| `fix: ...` or `perf: ...`                                   | patch (1.2.0 to 1.2.1)                                         |
| `feat: ...`                                                 | minor (1.2.0 to 1.3.0)                                         |
| `feat!: ...` or a `BREAKING CHANGE:` footer                 | major (1.2.0 to 2.0.0)                                         |
| `docs`, `chore`, `ci`, `test`, `refactor`, `deps`, `docker` | no release (`deps` and `docker` are the types Dependabot uses) |

It then updates `CHANGELOG.md` and the version in `package.json`, tags the commit (`v1.2.0`) and creates a [GitHub Release](https://github.com/koushikpuppala/nestjs-template/releases) with the notes. Pull request titles must follow Conventional Commits (the `PR Title` check enforces it), so the title you write is the release note.

"Use this template" always copies the latest `master`. To start from an older version, download that release's source from the Releases page.

## After you create a repo from this template

1. Change `name`, `repository`, `bugs` and `author` in `package.json`, and the copyright line in `LICENSE`.
2. Replace the Notes example with your own feature, or keep it as a reference.
3. Replace `ApiKeyGuard` with real authentication.
4. Update `AGENTS.md` so it describes your project.
5. Remove the release tooling, or keep it for your own project: `release.config.mjs`, `.github/workflows/release.yml`, `CHANGELOG.md`, and the `semantic-release` packages in `package.json`. The workflow only runs in `koushikpuppala/nestjs-template`, so it does nothing in your copy until you change that line.

## License

[MIT](LICENSE)
