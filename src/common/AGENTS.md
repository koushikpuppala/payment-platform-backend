# Common

## Overview

Shared request plumbing that applies to every request: how a request gets an id, who may call it, what shape the answer has, and how errors and logs look. `CommonModule` registers the global pieces, so feature modules never wire them up themselves.

## Key files

| File                                 | Owns                                                                                                                                                                                                                                                    |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| common.module.ts                     | registers the filter, guard and interceptors app wide, and exports `PaginationService` and storage                                                                                                                                                      |
| context/requestContext.ts            | `AsyncLocalStorage` holding the request id, so any code can read it with `getRequestId()`                                                                                                                                                               |
| middlewares/                         | `createTrustedContextMiddleware` (request id, trust, client IP and user agent), `RequestContextMiddleware` (stores them), `bodyParserErrorHandler` (JSON errors for bad or oversized bodies)                                                            |
| decorators/                          | `@Message` sets the success message, `@Public` skips the key and the user, `@AllowAnonymous` skips the user only, `@RequireRole` limits a route to roles, `@AuthThrottle` turns on a sign in limit, `@CurrentAuth` and `@ReqContext` read who and where |
| guards/apiKey.guard.ts               | checks `x-api-key` when `API_KEY` is set, and records the actor (`api-key` or `anonymous`)                                                                                                                                                              |
| guards/accessToken.guard.ts          | checks the bearer token, then the session and user in the database on every request, then `@RequireRole`; sets `req.auth` and the actor `user:<id>`                                                                                                     |
| auth/, clock/                        | `TokenService` (access JWT and refresh token), `AuthCoreModule`; `Clock`, the one source of "now" for time rules                                                                                                                                        |
| interceptors/response.interceptor.ts | wraps every result in the standard response body                                                                                                                                                                                                        |
| interceptors/logger.interceptor.ts   | logs one line per successful request                                                                                                                                                                                                                    |
| filters/globalException.filter.ts    | turns every error into the same body with `error: true` and a registry `code`                                                                                                                                                                           |
| errors/                              | `ERROR_CODES` registry (code to status), `AppException`, `buildErrorBody`                                                                                                                                                                               |
| openapi/                             | the OpenAPI document: `buildOpenApiDocument`, `mountApiDocs`, shared schemas (`dto/`) and decorators (`decorators/`)                                                                                                                                    |
| pipes/, validators/, dto/            | the one `ValidationPipe` (field errors), `IsIsoDateTime`, `IsAfterField`, `PageQueryDto`, `DateRangeQueryDto`                                                                                                                                           |
| logger/logger.service.ts             | the one logger (Winston), also used for Nest's own messages: console, rotating files, audit channel, optional Sentry                                                                                                                                    |
| service/pagination.service.ts        | `resolve` (page to skip and take) and `build` (rows to `Paginated<T>`)                                                                                                                                                                                  |
| storage/storage.service.ts           | example file storage on local disk under `STORAGE_DIR`                                                                                                                                                                                                  |
| utils/                               | `redact` (hides secrets in logs), `parseTrustProxy` and `throttle` (per minute limits read from the environment)                                                                                                                                        |

## Request flow

1. `createTrustedContextMiddleware` gives the request an id and decides whether to believe the forwarded client address, user agent and request id (only with the valid service key). `RequestContextMiddleware` stores them. The JSON body is read with a size limit, then helmet and CORS apply.
2. `ThrottlerGuard` enforces the rate limit (by the client address of step 1), then `ApiKeyGuard` checks `x-api-key` when `API_KEY` is set, then `AccessTokenGuard` checks the signed in user. The order is fixed. `@Public()` skips the key and the user, `@AllowAnonymous()` skips only the user, `@SkipThrottle()` skips the limit.
3. `ValidationPipe` checks the body and query against the DTO class. Unknown fields are rejected, and a failure answers `VALIDATION_FAILED` with an `errors` list. A route marked `@IdempotentRoute()` has its `Idempotency-Key` checked by a guard first.
4. The controller calls the service. The service uses `DatabaseService` (Prisma) and `CacheService` (Redis).
5. `ResponseInterceptor` wraps the result as `{ message, statusCode, timestamp, endpoint, requestId, result, count, pagination }`. `LoggerInterceptor` logs one line.
6. If anything throws, `GlobalExceptionFilter` answers with the same shape and `error: true`.

## Conventions

- Global pieces register in `common.module.ts` with `APP_FILTER`, `APP_GUARD` and `APP_INTERCEPTOR`, so they can inject services. Middlewares are the exception: `bootstrap.ts` adds them with `app.use(new X().use)`, so a middleware's `use` must not rely on `this`.
- Interceptors run in the order listed on the way in and in reverse on the way out. Keep `LoggerInterceptor` before `ResponseInterceptor`.
- Controllers return plain data. A list method returns `Paginated<T>` (`{ data, pagination }`) and the response interceptor fills `result`, `count` and `pagination`. Never build the response body by hand.
- Throw `AppException('CODE', 'message')` for an error with a code of its own. A Nest `HttpException` (`NotFoundException`) still works: the filter gives it the registry code for its status. The filter never shows the text of a 5xx.
- The logger takes a message, then in any order an `Error`, a context name (string) and a meta object: `logger.error('Could not save', error, 'NotesService', { noteId })`. It is always on. Files and Sentry are options (`LOG_TO_FILE`, `ENABLE_SENTRY`), never a reason to skip logging.
- Audit lines go through `logger.audit(...)`, which has its own channel (the audit file, or the console tagged `channel: audit` when files are off). Only `AuditLogService` calls it, after the transaction commits.
- `AppThrottlerGuard` answers 429 `RATE_LIMITED` with a plain `Retry-After` header (the stock guard sends `Retry-After-write` for the `write` throttler).
- Rate limits live in `common.module.ts` (`default` for every request, `write` for POST, PATCH and DELETE). Their numbers come from `THROTTLE_LIMIT` and `THROTTLE_WRITE_LIMIT`, read on each request.
- Put anything that may hold secrets through `redact` before it is logged. Add new key patterns to `SENSITIVE_KEY`.
- Read per request data from `requestContextStorage` (or `getRequestId()`), never from a module level variable.
- Shared types used here live in `src/types`, not in these files.
- `StorageService` keeps the same method names if you swap local disk for S3 or similar, so callers do not change.

## Gotchas

- `RequestContextMiddleware` reads `req.context` and `req.requestId`, so it must be added after `createTrustedContextMiddleware` in `bootstrap.ts`.
- `AccessTokenGuard` must stay right after `ApiKeyGuard` in `common.module.ts`: `@AllowAnonymous()` routes still need the key.
- A throttler's own `skipIf` replaces the global one, so every named throttler repeats the `THROTTLE_ENABLED` check.
- Never use `Date.now()`, `new Date()` or SQL `now()` for a time rule (expiry, rotation, caps): inject `Clock`.
- `ApiKeyGuard` lets everything through when `API_KEY` is empty. That suits local development, production refuses to start without it. The user check of `AccessTokenGuard` is always on.
- `redact` only walks plain objects and arrays. It leaves `Date`s alone on purpose: copying one key by key turns it into `{}`.
- `LoggerInterceptor` skips paths that start with `/api/health`. Change both if you move the health routes.
- The filter hides the text of any 5xx error from the client on purpose. Read the log (it has the stack) to find the cause.
- `StorageService` refuses keys that climb out of the storage folder (`../x`). Keep that check if you rewrite it.

_Drafted by /audit from the repo, worth a quick human pass. Edit freely: once a line stops matching this draft, later runs treat it as curated and will flag rather than overwrite it._
