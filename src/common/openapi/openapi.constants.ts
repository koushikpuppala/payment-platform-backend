// Names and paths shared by the document builder, the Swagger setup and the tests.

/** Fixed on purpose. The release commit bumps package.json, which would break the drift check (spec 0003). */
export const API_VERSION = '1'

/** The security scheme of the Next to backend service key. Same name as the header the guard reads. */
export const API_KEY_HEADER = 'x-api-key'

/** The bearer scheme for user sessions. Every protected operation names it together with the service key. */
export const BEARER_SCHEME = 'bearer'

/** Where the Swagger page and the raw document are served (without the global prefix, so they are explicit). */
export const DOCS_PATH = 'api/docs'
export const DOCS_JSON_PATH = 'api/docs/openapi.json'

/** Operation extensions this app writes into the document, so a test (and a reader) can tell what a route is. */
export const X_PAGINATED = 'x-paginated'
export const X_UNTHROTTLED = 'x-unthrottled'
export const X_IDEMPOTENT = 'x-idempotent'

/** The header that carries an idempotency key, and the one that marks a replayed answer. */
export const IDEMPOTENCY_KEY_HEADER = 'Idempotency-Key'
export const IDEMPOTENT_REPLAYED_HEADER = 'Idempotent-Replayed'
