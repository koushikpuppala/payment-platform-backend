# 0003. API contract and conventions

**Date**: 2026-12-05
**Status**: In Progress

## Summary

The backend and the frontend now share one written contract: an OpenAPI document (a machine readable list of every route, input and output) that the backend generates from its own code. The frontend commits a copy of it and builds typed calls from it, and CI in both repos fails if the two copies drift apart. The same spec fixes the everyday rules every route follows: one error body with stable error codes, one paging and sorting style, one money shape, and one idempotency header rule. Build it as one thin thread first (the audit log list, called through a typed client), then add each rule on top.

## Requirements

**User stories**:
- As a frontend developer, I want typed calls generated from the backend's document so that a changed field breaks the build, not a customer.
- As a frontend developer, I want every error to carry a stable code and a field list so that forms and screens can react without reading message text.
- As a backend developer, I want one decorator and one registry per rule (errors, lists, idempotency, money) so that a new route follows the contract without copying code.
- As a reviewer, I want a Swagger page in development and a committed `openapi.json` so that the API can be read without running the code.

**Acceptance criteria** (the contract, each criterion is IDed and independently checkable):
- **AC-1**: With `SWAGGER_ENABLED` true, the backend serves the Swagger page at `/api/docs` and the document at `/api/docs/openapi.json`, both without the API key and outside the rate limit. With it false both return 404. It defaults to true outside production and false in production. A relaxed Content Security Policy applies to `/api/docs` only; every other route keeps the strict policy.
- **AC-2**: `pnpm openapi:generate` (runs `nest build` then `node dist/openapi.js`) writes `openapi.json` at the backend root without listening on a port and without PostgreSQL or Redis running. One function, `buildOpenApiDocument(app)`, builds the document for the script and for the tests. The output is byte stable: two runs give identical bytes (keys sorted by code unit, tab indent, trailing newline, a fixed `info.version`, no timestamps). Arrays such as `parameters` and `tags` keep declaration order. `openapi.json` and the frontend's generated types file are excluded from Biome so formatting never rewrites them.
- **AC-3**: The document contains the shared schemas `<Dto>Envelope` and `<Dto>PageEnvelope` (one concrete schema per payload), `PaginationMeta`, `ErrorResponse`, `FieldError`, `Money` and an `ErrorCode` enum. It declares the security schemes `x-api-key` and a bearer token. Every operation lists the standard error responses: 401, 403, 429 and 500, and 400 where it takes input (has `parameters` or a `requestBody`). A public or unthrottled route drops the codes that cannot happen on it (`@ApiStandardErrors({ public, unthrottled })`), and the contract test honours those options. A list operation carries `x-paginated: true`.
- **AC-4**: Every error body (from a controller, the validation pipe, the throttler, the body parser or an unexpected failure) has `error: true`, a `code` from the registry and the existing envelope fields. A `VALIDATION_FAILED` body also carries `errors: [{ field, message }]`, one entry per failed constraint in class-validator order, with dotted paths (`items.0.amount`), the unknown property name for a rejected extra field, and `message` equal to the first entry's message. A 5xx body never shows the real message. Statuses follow one policy: 400 for a body or query that fails its DTO, 422 for a well formed request the money rules refuse, 409 when the current state blocks it, plus 401, 403, 404, 413, 415, 429, 500 and 503. A status with no registry code falls back to `BAD_REQUEST` (400) for an unmapped 4xx and `INTERNAL_ERROR` (500) for an unmapped 5xx. A 429 and a 503 carry `Retry-After`.
- **AC-5**: Every list endpoint takes `page` (default 1), `limit` (default 20, maximum 100), flat filters and `sort` (one value, a leading `-` means descending, checked against a const allowlist in the query DTO, with `id` as the tie breaker in the same direction). A `limit` above 100 returns 400. A page beyond the last returns 200 with `result: []` and `pagination` holding the requested `page`, the `limit`, the real `total` and `totalPages = max(1, ceil(total / limit))`, and `count` equals `total`. Filters named `from` and `to` take ISO 8601 date times that must end in `Z` or carry an offset, `from` inclusive and `to` exclusive, and `from` at or after `to` returns 400 on field `to`.
- **AC-6**: A route marked `@IdempotentRoute()` documents a required `Idempotency-Key` header and enforces its format: 8 to 64 characters of letters, digits, underscore and hyphen. The check runs in a guard before the pipes, so a bad key fails before the body is validated. A missing key returns 400 `IDEMPOTENCY_KEY_REQUIRED`, a malformed one 400 `IDEMPOTENCY_KEY_INVALID`. The registry also holds `IDEMPOTENCY_KEY_REUSED` (422, same key with a different body) and `IDEMPOTENCY_KEY_IN_FLIGHT` (409). A replayed answer carries `Idempotent-Replayed: true`, documented as a 2xx response header. The routes that must use it are create payment, retry with a new attempt and create refund; reconcile does not.
- **AC-7**: Money is always the `Money` object `{ amount, currency }`, with `amount` an `integer` of `format: int64` in minor units and `currency` the enum `INR` or `USD`. Ids are UUID strings (`format: uuid`). Timestamps are ISO 8601 UTC strings with milliseconds and a trailing `Z`. No floats on money anywhere in the document.
- **AC-8**: The frontend commits `openapi.json` and the types generated from it. `pnpm api:sync` copies `openapi.json` from the backend checkout (`BACKEND_REPO_PATH`, default `../payment-platform-backend`) and `pnpm api:generate` builds the types from the local copy. `backendFetch(request)` (adds `x-api-key`, `cache: 'no-store'`, and turns a network failure into a synthetic 503 body with the frontend only code `NETWORK_ERROR`) is the `fetch` handed to `createClient<paths>`, and a `call()` helper maps `{ data, error }` to one result type. A server only loader (not a `'use server'` action, which would be public) calls `GET /api/v1/audit-logs` through the typed client and returns `{ ok: true, result, pagination, message }` or `{ ok: false, code, errors?, message, requestId }`, built from the generated schema types.
- **AC-9**: Backend CI regenerates `openapi.json` in the `unit` job (after `db:generate` and `build`, no database needed) and fails if it differs from the committed file. Frontend CI checks out the backend repo into `backend/` (the branch with the same name as the pull request branch if `git ls-remote --heads` finds it, else `master`), fails if `cmp` finds the frontend `openapi.json` differs from the backend's, regenerates the types and fails if they differ from the committed ones. `github.head_ref` reaches the shell through `env:`, never inline in `run:`.
- **AC-10**: A change that adds an optional response field, a route or an error code stays in `/api/v1`. Removing or renaming a field, changing a type or a meaning, adding a required request field, or tightening validation on existing input needs a new route version (`/api/v2`). Code that switches on `ErrorCode` or an enum must keep a `default` branch, so a new value never breaks the frontend. The rule is written in both repos' `AGENTS.md`. This one is checked by review, not by a test.
- **AC-11**: Backend e2e tests prove the contract: the in process document deep equals the committed `openapi.json`, it has the shared schemas and security schemes, every operation lists the standard errors, every operation marked `x-paginated` lists `page`, `limit` and `sort`, and a validation failure, a 404, a 429 (with `Retry-After`), a 415 and a body too large each return the standard error body with the right code.

## Decision

**Chosen option**: Option 1: Generate the document from code, commit it in both repos, and fail CI on drift

The backend generates `openapi.json` from its DTOs and explicit `@ApiProperty` decorators with `@nestjs/swagger` (the Nest CLI plugin is not used, because it only runs inside `nest build` and the tests would then check a different document than the one committed), the frontend builds typed calls from a committed copy with `openapi-typescript` and `openapi-fetch`, and a small set of shared rules (error registry, list rules, idempotency header, money object) is enforced by shared decorators, typed codes and a contract test. The custom idempotency guard is used instead of the first party `@nestjs/idempotency` because spec 0001 (rule 12) needs a database key written in the payment's own transaction.

**Implementation skills**: `nestjs-production` (`nestjs/agent-skills`, `.claude/skills/nestjs-production/`) · `openapi-swagger-nestjs` (`davidcastagnetoa/skills`, `.claude/skills/openapi-swagger-nestjs/`) · `openapi-to-typescript` (`softaworks/agent-toolkit`, `.claude/skills/openapi-to-typescript/`, frontend repo) · `openapi-fetch` (`prescottprue/agent-skills`, `.claude/skills/openapi-fetch/`, frontend repo)

## Rationale

Reasoning and options: see [rationale.md](rationale.md).

## Standard definition

**Canonical pattern**:

Backend, a list route (the audit log list is the first one):

```ts
@Controller('audit-logs')
@ApiTags('Audit logs')
export class AuditLogController {
	@Get()
	@Message('Audit logs fetched successfully.')
	@ApiPaginatedEnvelope(AuditLogDto)
	@ApiStandardErrors()
	list(@Query() query: QueryAuditLogDto) {
		return this.auditLog.list(query)
	}
}
```

Backend, a refused request. The registry owns the status, so a code and its status cannot disagree:

```ts
// src/common/errors/errorCodes.ts
export const ERROR_CODES = {
	VALIDATION_FAILED: { status: 400 },
	PAYMENT_ALREADY_ALLOCATED: { status: 409 },
	REFUND_EXCEEDS_COLLECTED: { status: 422 },
} as const

throw new AppException('REFUND_EXCEEDS_COLLECTED', 'The refund is larger than what was collected.')
```

Backend, a money moving route:

```ts
@Post()
@IdempotentRoute()
@ApiEnvelope(PaymentDto)
@ApiStandardErrors()
create(@Body() body: CreatePaymentDto, @IdempotencyKey() key: string) {}
```

Frontend, a typed call through the single entry point (it reads `BACKEND_URL` and `BACKEND_API_KEY` only through `constants/api`):

```ts
// src/lib/apiClient.ts: backendFetch is the fetch given to createClient<paths>
export const api = createClient<paths>({ baseUrl: BASE_API_URL, fetch: backendFetch })

// a server only loader, not a 'use server' action
const result = await call(
	api.GET('/api/v1/audit-logs', {
		params: { query: { page: 1, limit: 20, sort: '-createdAt' } },
	}),
)
```

Error body:

```json
{
	"message": "limit must not be greater than 100",
	"error": true,
	"code": "VALIDATION_FAILED",
	"errors": [{ "field": "limit", "message": "limit must not be greater than 100" }],
	"statusCode": 400,
	"timestamp": "2026-12-05T10:00:00.000Z",
	"endpoint": "GET /api/v1/audit-logs?limit=500",
	"requestId": "Xk2p9f0aLq"
}
```

**Replaces**:
- Error bodies with only a joined message string, and any `throw` of a hand written status and message pair for a domain rule
- A list endpoint that clamps a too large `limit`, or builds its own paging maths
- Hand written frontend response types for backend routes
- Documenting a route by hand in a README or a comment

**Enforcement**:
- Types: `AppException` takes only a key of `ERROR_CODES`, and the frontend gets the `ErrorCode` union from the generated types, so an unknown code does not compile.
- CI: backend regenerate and diff, frontend cross repo diff and types diff (AC-9).
- Contract e2e test (AC-11): walks every operation in the generated document and fails if one lacks the standard errors or a list lacks `page`, `limit` and `sort`.
- Review: a new domain error code is added to `ERROR_CODES` in the same pull request as the route that throws it.

**Rollout**: New code follows it immediately. This row migrates the code that exists today: the audit log list, the health routes (documented, unversioned) and the three webhook routes when they land (documented under a Webhooks tag, not used by the typed client).

**Exceptions**: Webhook routes take the provider's raw body and fixed paths (spec 0001, rule 7), so they skip the `ApiEnvelope` and the list rules; they still document their error responses. Health routes stay unversioned and cheap (spec 0001).

## Feature design

**API surface** (the routes this row adds or changes; later rows add their own and follow the standard above):
| Endpoint | Method | Key inputs | Key outputs | Auth | Key errors |
|---|---|---|---|---|---|
| `/api/docs` | GET | none | Swagger page | none (only when `SWAGGER_ENABLED`) | 404 when off |
| `/api/docs/openapi.json` | GET | none | the OpenAPI document | none (only when `SWAGGER_ENABLED`) | 404 when off |
| `/api/v1/audit-logs` | GET | `page`, `limit`, `sort`, `entity`, `entityId`, `action`, `requestId`, `from`, `to` | `ApiEnvelope` of `AuditLogDto` with `PaginationMeta` | `x-api-key` (user permission arrives with the roles spec) | 400, 401, 429 |
| `/api/health`, `/api/health/ready` | GET | none | status | none | 503 on `ready` when a dependency is down |

**Error code registry** (starting set; each feature adds its own domain codes in the same pull request):
| Code | Status | Raised by |
|---|---|---|
| `VALIDATION_FAILED` | 400 | the validation pipe (carries `errors`) |
| `BAD_REQUEST` | 400 | other 400s, such as a body that is not JSON |
| `IDEMPOTENCY_KEY_REQUIRED` | 400 | `@IdempotentRoute()` when the header is missing |
| `IDEMPOTENCY_KEY_INVALID` | 400 | `@IdempotentRoute()` when the header fails the format |
| `UNAUTHORIZED` | 401 | the guards |
| `FORBIDDEN` | 403 | permission and ownership checks |
| `NOT_FOUND` | 404 | missing or out of scope resource |
| `CONFLICT` | 409 | a state conflict with no domain code |
| `IDEMPOTENCY_KEY_IN_FLIGHT` | 409 | the idempotency service (spec 0001, rule 12) |
| `PAYLOAD_TOO_LARGE` | 413 | the body parser |
| `UNSUPPORTED_MEDIA_TYPE` | 415 | the body parser (encoding or charset) |
| `UNPROCESSABLE` | 422 | a refused request with no domain code |
| `IDEMPOTENCY_KEY_REUSED` | 422 | the idempotency service |
| `RATE_LIMITED` | 429 | the throttler (also sets `retry-after`) |
| `INTERNAL_ERROR` | 500 | any unexpected failure |
| `SERVICE_UNAVAILABLE` | 503 | the database is unavailable (also sets `retry-after`) |

Fallback: a Nest exception with a status that has no entry (405, 406 and so on) becomes `BAD_REQUEST` with status 400 if it is a 4xx and `INTERNAL_ERROR` with status 500 if it is a 5xx. `NETWORK_ERROR` is a frontend only code for a backend that could not be reached; it is not in the backend registry or the document.

**Value sourcing** (every value each action produces or displays names where it comes from):
| Action | Value produced / displayed | Source |
|---|---|---|
| Any error | `code` | `AppException.code`; otherwise the registry code for the HTTP status of a Nest exception (`NotFoundException` gives `NOT_FOUND`) |
| Any error | `status` | the registry entry for the code, never typed beside it |
| Validation failure | `errors[].field`, `errors[].message` | the class-validator errors, through a `ValidationPipe` `exceptionFactory`: one entry per failed constraint, property names joined with dots, array indexes as numbers (`items.0.amount`), the unknown property name for a rejected extra field |
| Validation failure | top level `message` | the first `errors[]` entry's message |
| `AppException` | `code`, `message`, `errors?` | the registry key, the thrower's message, and an optional list; it extends `HttpException` with a `{ code, message, errors }` response the filter reads |
| Any response | `requestId` | `request.requestId` (existing) and the `x-request-id` response header. The backend keeps creating its own id; the Next server does not forward one in this row, it shows the response's id (accepting a valid incoming id is for the sign in spec) |
| 429 | `Retry-After` | a `ThrottlerGuard` subclass overriding `throwThrottlingException`, taking the wait from the throttler's `timeToBlockExpire` (the stock guard sends `Retry-After-write` for the named `write` throttler) |
| 415, 413, 400 from the body parser | `code` | the body parser handler reads the registry, not its own table |
| List | the `sort` allowlist and default | a const array in each query DTO (`@IsIn` and `@ApiProperty({ enum })`), the audit log default is `-createdAt`; one shared `toOrderBy(sort, default)` returns `[{ field: dir }, { id: dir }]` |
| List | `from` and `to` | `IsISO8601({ strict: true })` plus a check for `Z` or an offset, both filtering `createdAt` on the audit log |
| Audit log list | the fields of `AuditLogDto` | every column of the audit row except `userAgent`, through an explicit mapper; the Json columns `oldData` and `newData` are `type: object` with `additionalProperties: true` |
| Money schema | `amount`, `currency` | the `Money` schema: `integer` `int64`, and the enum `INR` or `USD` |
| 5xx | the message shown | the fixed text `Internal Server Error`; the real message goes to the log only |
| List | `pagination.*`, `count` | `PaginationService.build` (existing) |
| List | the sort order | the `sort` param checked against the endpoint's allowlist, then `id` |
| Document | `info.version` | a fixed constant `API_VERSION = '1'`, not `package.json`, because the release commit bumps that version and would break the drift check |
| Document | `servers` | left out, so clients use their own `BACKEND_URL` |
| Document | security scheme header name | the `x-api-key` constant already used by the API key guard |
| Document | envelope schema names | `<Dto>Envelope` and `<Dto>PageEnvelope`, produced by `@ApiEnvelope(Dto)` and `@ApiPaginatedEnvelope(Dto)` through `ApiExtraModels` and `getSchemaPath` |
| Idempotent route | the key inside the handler | `IdempotencyKeyGuard` stores the checked key on the request, and the `@IdempotencyKey()` parameter decorator reads it |
| Idempotent replay | `Idempotent-Replayed` header | set by the idempotency service when it returns a stored answer (built in the payment spec) |
| Typed client | base URL, service key | `BACKEND_URL` and `BACKEND_API_KEY`, read only through `constants/api` (`BASE_API_URL`, `API_KEY`), never directly |
| Typed client | result type | `call()` maps `{ data, error }` to `{ ok: true, result, pagination, message }` or `{ ok: false, code, errors?, message, requestId }`, built from `components['schemas']` |
| Frontend CI | which backend branch | `github.head_ref` through `env:`, kept only if `git ls-remote --heads` finds it on the backend, else `master`; read access comes from the backend deploy key or token secret below |
| Generator script | environment | placeholder values for the required settings (`DATABASE_URL` and the others `Configuration` insists on), `NestFactory.create(AppModule, { logger: false })`, never `init()` or `listen()`, and `instrument.js` skipped |

**Key invariants**:
- The committed `openapi.json` equals what the code generates, in both repos, on every merged commit.
- An error body always has a registry code, and the status is the registry's status for that code.
- Money never travels as a bare number: it is always a `Money` object.
- A route that must carry an idempotency key rejects a request without a valid one before any work starts.
- `limit` never exceeds 100 and a client never silently gets fewer rows than it asked for.

**Security model**: The document and the Swagger page hold no secrets (generated from code, with fake examples), but they map every money and auth route, so they exist only when `SWAGGER_ENABLED` is true. In production the default is false, an explicit true is honoured with a startup warning in the log. They are mounted as raw Express routes (`SwaggerModule.setup('api/docs', …, { jsonDocumentUrl: 'api/docs/openapi.json', raw: ['json'] })`), so the API key guard and the throttler do not touch them and no `@Public()` is needed. The relaxed Content Security Policy is `default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'`, and a request picks it only when its path is `/api/docs` or starts with `/api/docs/`; every other route keeps the strict one. The frontend loader that reads the audit log is `server only`, not a `'use server'` action, because every export of a `'use server'` file is a public endpoint and this one holds the service key. Every error hides 5xx detail. Compliance: payments are in scope (PCI DSS cardholder data never reaches this API, only provider references and amounts), so no example in the document may contain a real card, token or key.

**Configuration required**:
- `SWAGGER_ENABLED`: serves the Swagger page and document (default true outside production, false in production); add to `Configuration` and `.env.example`
- CI access in the frontend repo to read `payment-platform-backend`: a read only deploy key (one repo, no expiry, recommended) or a fine grained read only token, stored as the secret `BACKEND_REPO_READ_TOKEN` (you create this one by hand). Dependabot runs cannot read Actions secrets, so the job skips for `dependabot[bot]` or the same secret is added under Dependabot secrets. If the backend repo is public no secret is needed.

**Critical test scenarios** (each maps to an acceptance criterion in ## Requirements):
- Happy path: start with `SWAGGER_ENABLED` true, fetch `/api/docs/openapi.json`, find the shared schemas and security schemes, verifies **AC-1**, **AC-3**
- Happy path: generate the document twice with no database or Redis running, compare bytes, verifies **AC-2**
- Happy path: the frontend loader lists audit logs through the typed client against a mocked fetch and returns result and pagination, and a network failure comes back as `{ ok: false, code: 'NETWORK_ERROR' }`, verifies **AC-8**
- Happy path: the in process document deep equals the committed `openapi.json`, verifies **AC-2**, **AC-11**
- Failure case: `?limit=500` returns 400 `VALIDATION_FAILED` with `errors[0].field === 'limit'`, verifies **AC-4**, **AC-5**
- Failure case: a page past the end returns 200 with `result: []` and the right `pagination`, and `from` at or after `to` returns 400 on field `to`, verifies **AC-5**
- Failure case: a throttled request returns 429 `RATE_LIMITED` with `Retry-After`, an oversized body returns 413 `PAYLOAD_TOO_LARGE`, an unsupported encoding returns 415, a crash returns 500 `INTERNAL_ERROR` with the fixed text, verifies **AC-4**
- Failure case: an `@IdempotentRoute()` handler with no key or a bad key returns the two 400 codes, verifies **AC-6**
- Contract: every operation lists the standard errors and every list lists `page`, `limit`, `sort`, verifies **AC-3**, **AC-5**, **AC-11**
- Auth/permission: `SWAGGER_ENABLED` false returns 404 for both docs routes and the strict policy header stays on every other route, verifies **AC-1**
- Drift: change a DTO without regenerating and CI fails in the backend; change the frontend copy and CI fails in the frontend, verifies **AC-9**

## Build plan

Tracer Bullet: one thin thread through both repos first (task 2 and 3), then the rules on top.

1. [x] Spike on the backend: add `@nestjs/swagger` 12.1.3 with explicit `@ApiProperty` decorators (no CLI plugin). Write `src/openapi.ts` with `buildOpenApiDocument(app)` and `pnpm openapi:generate` (`nest build && node dist/openapi.js`): placeholder environment, `NestFactory.create(AppModule, { logger: false })`, never `init()` or `listen()` so the database and Redis never connect, write the file and exit without `app.close()`, skip `instrument.js`. Sort keys, tab indent, trailing newline. Exclude `openapi.json` from Biome. Run it twice with no services up and compare bytes, satisfies **AC-2**
2. [x] Backend thread: `SWAGGER_ENABLED` in `Configuration` and `.env.example`, `SwaggerModule.setup` as raw routes in `configureApp`, the relaxed policy chosen per request by path, and the audit log list documented through a first `@ApiPaginatedEnvelope` (with `x-paginated: true`) and an explicit `AuditLogDto` mapper, satisfies **AC-1**, **AC-3**
3. [x] Frontend thread: add `openapi-typescript` 7.13 and `openapi-fetch` 0.17, `pnpm api:sync` and `pnpm api:generate`, exclude the generated types and `openapi.json` from Biome, the committed copies, `backendFetch` and `createClient<paths>` in `lib/apiClient`, the `call()` helper, and a `server only` audit log loader with a test. Rewrite the `src/actions/AGENTS.md` rule that says actions return an `ApiResponse` through `apiFetch`. Run the generator on TypeScript 7 and, if it fails, pin a TypeScript 6 alias for the generator only, satisfies **AC-8**
4. [x] Error contract on the backend: `ERROR_CODES` registry (with the fallback rule), `AppException`, `ErrorCode` type, the filter emitting `code` and `errors`, the validation pipe `exceptionFactory`, the body parser handler reading the registry (adding 415), and a `ThrottlerGuard` subclass that throws `AppException('RATE_LIMITED')` with `Retry-After`. Add the `ErrorResponse`, `FieldError` schemas and `@ApiStandardErrors({ public, unthrottled })`, satisfies **AC-3**, **AC-4**
5. [x] List contract on the backend: a shared paging DTO, a `toOrderBy` helper with the const allowlist pattern and the `id` tie breaker, `limit` above 100 rejected, `from` and `to` with their checks, applied to the audit log list, satisfies **AC-5**
6. [x] Idempotency contract on the backend: `@IdempotentRoute()` (metadata, `ApiHeader` with the pattern, and `IdempotencyKeyGuard`), `@IdempotencyKey()`, the two 400 codes, the two reserved codes, the `Idempotent-Replayed` response header in the document. No payment route exists yet, so cover it with a unit test and a test controller, satisfies **AC-6**
7. [x] Shared value schemas on the backend: the `Money` schema with the `toMoney()` mapper AGENTS.md describes (add it if it does not exist yet), plus `uuid` and `date-time` schema helpers for DTOs, satisfies **AC-7**
8. [x] Frontend error mapping: `ErrorCode` union from the generated types with a `default` branch pattern, `call()` returning `code`, `errors` and `requestId`, tests for 400, 409, 422 and a network failure, satisfies **AC-4**, **AC-8**
9. [ ] CI: backend generate and diff step in the `unit` job; frontend job that checks out the backend into `backend/` (same branch name through `env:` and `git ls-remote`, else `master`), compares `openapi.json` with `cmp`, regenerates the types and diffs them, and skips for Dependabot, satisfies **AC-9**
10. [x] Backend contract e2e tests: document deep equal to the committed file, document shape, every operation has the standard errors, every `x-paginated` list has the list params, and the error bodies from AC-4, satisfies **AC-11**, **AC-1**, **AC-4**, **AC-5**
11. [x] Docs: an API conventions section in both repos' `AGENTS.md` (registry rule, list rule, idempotency rule, regenerate commands, paired pull request flow and merge order, versioning policy of AC-10), satisfies **AC-10**

## Consequences

**Positive**:
- A changed field breaks the frontend build or CI, not a customer.
- Forms get field level errors and the UI can tell two 409s apart by code.
- Later rows (sign in, payments, refunds) start from ready decorators, a registry and a typed client instead of inventing each one.
- The document doubles as the reviewer's map of the API for the assignment report.

**Negative / tradeoffs**:
- Every contract change is two pull requests with the same branch name, merged in order (backend first). Once the backend merges, unrelated frontend pull requests fail the drift check until the paired one merges, and a frontend run that was green earlier is not re-run, so merge the frontend pull request right after or re-run its CI.
- The frontend CI needs cross repo read access that someone must create, and rotate if it is a token.
- Every DTO field is described with an explicit `@ApiProperty` next to its validator, which is more typing than the CLI plugin would need. `openapi-typescript` on TypeScript 7 is unproven, so task 3 is a spike that may fall back to a TypeScript 6 alias for the generator.
- The generator script works around startup (placeholder environment, no `init()`), so a future change that makes a service connect in its constructor would break generation; the byte stability test in CI catches it.
- A fixed `info.version` means the document does not show the release number.

**Neutral**:
- CORS stays exactly as spec 0001 left it, because no browser calls the backend (the CORS change in scope row 4 is dropped).
- `apiFetch` stays the one place that talks to the backend; its behaviour (never throws) is kept.
- Webhook routes are documented but excluded from the typed client's use.

## Follow-up

- [ ] Give the frontend CI read access to `payment-platform-backend` before task 9 can go green: a read only deploy key (recommended) or a fine grained token, stored as `BACKEND_REPO_READ_TOKEN`.
- [ ] Make the backend accept a valid incoming `x-request-id` (`^[A-Za-z0-9_-]{8,64}$`) when it trusts the Next server, as spec 0001 rule 6 describes; the request id middleware ignores it today. Belongs with the sign in spec.
- [ ] Backend `AGENTS.md` says the official NestJS skills are installed, but they were not in the skills folders. This session installed `nestjs-production`; run `npx @nestjs/skills add --agent all` if you want the rest.
- [ ] `nestjs-production` mentions a paid Observe MCP server for production traces. It was not connected; decide later whether you want it.
- [ ] The four skills installed in this run are not yet in each repo's `## Agent skills` list in `AGENTS.md`: `nestjs-production` and `openapi-swagger-nestjs` belong in the backend root `AGENTS.md`, `openapi-to-typescript` and `openapi-fetch` in the frontend root `AGENTS.md`. Both are project wide for the contract, so root is the right home.
- [ ] The sign in spec (row 6) and the permissions spec (row 10) replace the API key on `GET /api/v1/audit-logs` with `audit.read` and add the bearer scheme to the operations; keep the document in step.
- [ ] The payment specs (rows 8, 19, 21) apply `@IdempotentRoute()` and build the replay behaviour from spec 0001, rule 12.
- [ ] Consider a breaking change detector (`oasdiff`) later; CI only checks drift for now.
- [ ] The frontend `src/actions/AGENTS.md` and `lib/apiClient` tests change with task 3 (actions no longer return an `ApiResponse` through `apiFetch`).
