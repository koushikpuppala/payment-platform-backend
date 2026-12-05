# 0003. API contract and conventions: rationale

The build spec is [index.md](index.md). This file holds the reasoning and the evidence.

## Context

Two repos, `payment-platform-backend` (NestJS 12) and `payment-platform-frontend` (Next.js 16 with TypeScript 7), talk to each other with nothing written down between them. The backend answers with a good envelope (`message`, `statusCode`, `timestamp`, `endpoint`, `requestId`, `result`, `count`, `pagination`), and the frontend reads it through `apiFetch`, which today turns any failure into one message string. The shapes live in two copies of a hand written `ApiResponse` type. Nothing generates or checks them against each other.

That is fine for a health page. It stops being fine at the first payment. The frontend must tell a refused refund (422) from a request still in flight (409) from a duplicate key reused with a different body (422 again), and a form must mark the field that failed. Today the only signal is the message text. Money adds a second pressure: an amount that travels as a bare number, a timestamp with no zone, or a list that silently returns fewer rows than asked for are the small inconsistencies that turn into reconciliation bugs.

Spec 0001 already fixed the surrounding facts: the browser never calls the backend, the Next server is the only client, routes sit under `/api/v1`, the backend serves the OpenAPI document that is the contract, the frontend commits a snapshot with generated types and CI fails on drift, and idempotency is a database key with its own 409 and 422 answers. What is not decided is the tooling, the error and list shapes, how the two repos stay in step, and how a rule is enforced rather than remembered.

Row 4 also has to stay small enough to finish in a two day assignment while every later row (sign in, payments, webhooks, refunds) builds on it.

## Options considered

The choice is about how the contract is produced and enforced.

### Option 1: Generate the document from code, commit it in both repos, fail CI on drift

The backend generates `openapi.json` from DTOs and decorators, the frontend generates types from a committed copy, shared decorators and a typed error registry carry the rules, and a contract test walks the document.

**Pros**:
- The document cannot disagree with the code, because the code is its source.
- A changed field breaks the frontend type check or CI, so drift is caught before merge.
- Rules live in decorators and types, so a new route copies nothing.

**Cons**:
- Two linked pull requests for every contract change, and a cross repo CI token.
- Depends on the Nest CLI plugin and on `openapi-typescript` working with TypeScript 7, both unproven here.

### Option 2: Write the OpenAPI document by hand, contract first

A person writes `openapi.yaml`, and both sides build from it.

**Pros**:
- A real contract exists before any code, and it is easy to review.
- No generator risk on either side.

**Cons**:
- Nothing ties the document to the DTOs, so code and document disagree the first busy afternoon.
- Every field is written twice, once in the document and once in a DTO.

### Option 3: Share types only, no document and no CI check

Keep the hand written `ApiResponse` type, add the error code and list types to it in both repos, and rely on review.

**Pros**:
- Almost no tooling and no new dependency.

**Cons**:
- The two copies drift silently, which is the exact failure spec 0001 set out to prevent.
- No document for reviewers, so the assignment report has nothing to point at.

## Rationale

Option 1 is the only one that makes drift a build failure instead of a review habit, and it costs the least once the first thread works. Spec 0001 already chose a committed snapshot with a CI drift check, so Option 2 would reverse a recorded decision and Option 3 would drop it. Money is the deciding force: the pairs that go wrong in payment systems (amount without currency, 409 against 422, a silent clamp) are the pairs this spec turns into one object, one registry and one rejection rule that tests can see.

The risk is tooling, not design, so the build plan puts it first. Task 1 proves generation without a database, with one function shared by the script and the tests, and task 3 proves `openapi-typescript` on TypeScript 7 (it stays on its command line tool, which does not need the compiler API). If the generator fails on TypeScript 7, the fallback is small and named: a TypeScript 6 alias for the generator only.

The cross check by a second model changed the draft in these ways: the Nest CLI plugin was dropped for explicit decorators (above), `apiFetch` was split into `backendFetch` plus a typed `call()` because the typed client needs a `Request` in and a `Response` out, the audit log reader became a `server only` loader because a `'use server'` export is a public endpoint that would hold the service key, and the error registry, the throttler `Retry-After` header, the 415 status, the Biome exclusion for generated files and the CI details were all written down instead of left to the build.

Two smaller calls were made without a question:
- `info.version` is a fixed constant, not `package.json`. The release commit bumps the package version, and a document that carried it would fail the drift check on every release.
- The error body extends the current envelope instead of adopting RFC 9457 problem details. One body shape for every response keeps `apiFetch` and the typed client simple, and the problem details fields add little when the only client is our own Next server. The runner up stays open for a public API later.

The engineer's choices that shaped this: a `Money` object, flat filters with one `sort` param, page numbers with a total, stable `SCREAMING_SNAKE` error codes with a field list, the Swagger page off in production, 400 for shape and 422 for rules and 409 for state, a limit above 100 rejected, an idempotency key on every POST that moves money, drift checked in both repos, `openapi-fetch` on top of `apiFetch`, and the cross repo check by matching branch name.

### Tool choices weighed

| Layer | Picked | Runner up | Why |
|---|---|---|---|
| Backend generator | `@nestjs/swagger` 12.1.3 with explicit `@ApiProperty` decorators | the same with its CLI plugin | First party and matches Nest 12. You first picked the plugin. The cross check showed it only runs inside `nest build`, so Vitest and a script would produce a different document than the one committed, and its ESM behaviour was unconfirmed. Explicit decorators give one document everywhere. Plugin metadata loading stays a later option |
| Frontend types | `openapi-typescript` 7.13 | `@hey-api/openapi-ts` 0.99, `orval` 8.51 | Types only, command line, no TypeScript 7 compiler API needed; the others generate runtime code and do not declare TypeScript 7 support |
| Frontend client | `openapi-fetch` 0.17 on `apiFetch` | own typed wrapper | Types path, method, params and body for free in a very small runtime, no TypeScript peer |
| Drift check | commit and diff in both repos | published artifact with a pin | Works with one branch per scope and paired pull requests, needs no release step |

An official `@nestjs/openapi` package was looked for and not found. The `@nestjs/swagger` Nest CLI plugin behaviour on ESM and the exact generic envelope recipe were not confirmed by the landscape check, so both are covered by build task 1 and task 2 and recorded under Consequences.

## References

**Project sources** (verifiable, in this repo):
- Spec 0001 rules 1, 4, 5, 6, 7, 12 and 23: the two repos with one contract, the Next server as the only client, forwarded identity, webhook routes, idempotency and polling (`docs/specs/0001-payment-platform-stack/index.md`)
- Spec 0002: ids are UUID v7, and money counters follow the lock order (`docs/specs/0002-payment-data-model/index.md`)
- `AGENTS.md` (both repos) and `src/common/AGENTS.md`: the response envelope, `Paginated<T>`, `PaginationService`, the exception filter and the `toMoney()` rule
- `src/bootstrap.ts`: strict Content Security Policy, CORS and the global `ValidationPipe`
- Installed skills: `nestjs-production`, `openapi-swagger-nestjs`, `openapi-to-typescript`, `openapi-fetch`

**Practices & standards**:
- Idempotency keys for money operations, with a replay signal on the response
- Contract first drift detection: generate, commit, diff in CI
- HTTP status semantics: 400 malformed input, 409 conflict with current state, 422 refused by business rules, 429 with `Retry-After`
- Stable machine readable error codes beside human messages
- Money as an integer of minor units with a currency code

**Links** (web verified only):
- `@nestjs/swagger` on the npm registry (12.1.3, peer dependencies Nest `^12.0.0`, ESM package): https://registry.npmjs.org/@nestjs/swagger/latest
- `openapi-typescript` (7.13.0): https://registry.npmjs.org/openapi-typescript/latest
- `openapi-fetch` (0.17.0): https://registry.npmjs.org/openapi-fetch/latest
- `@hey-api/openapi-ts` (0.99.0, TypeScript peer range has no 7): https://registry.npmjs.org/@hey-api/openapi-ts/latest
- `orval` (8.51.0): https://registry.npmjs.org/orval/latest
- `typescript` (7.0.2): https://registry.npmjs.org/typescript/latest
- `@nestjs/openapi` (no such package, the registry returns 404): https://registry.npmjs.org/@nestjs/openapi/latest
- openapi-typescript issue 1368, the version 7 move to the TypeScript syntax tree: https://github.com/openapi-ts/openapi-typescript/issues/1368
- Not opened, so not linked: the TypeScript 7.0 announcement note that the compiler API is expected later, and the Nest CLI plugin documentation. Both are named under the build plan spikes as unconfirmed.
