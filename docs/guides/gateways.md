# Gateways, routing, webhooks and reconciliation

## The adapter seam

Every provider sits behind one interface (`GatewayAdapter` in `src/types/gateway.ts`). SDKs and provider calls are imported only inside `src/modules/gateways/adapters/<provider>/` (Biome enforces it).

| Method | Does |
| --- | --- |
| `createCheckout` | opens the provider's hosted page for one attempt, bound by `GATEWAY_TIMEOUT_MS` |
| `verifyWebhook` | checks the signature on the exact bytes and returns a provider neutral event, or null |
| `fetchStatus` | asks the provider what really happened to an attempt (reconcile) |
| `createRefund` | refunds part or all of a paid attempt |

| Provider | Hosted page | Idempotency | Signature |
| --- | --- | --- | --- |
| Stripe | Checkout Session | attempt id as Stripe's idempotency key | `stripe-signature`, 5 minute window |
| Razorpay | Payment Link (INR) | link looked up by `reference_id` before creating | hex HMAC SHA256 of the body |
| Cashfree | Payment Link (INR) | our attempt id as `link_id`, which Cashfree refuses twice | base64 HMAC SHA256 of timestamp plus body, 5 minute window |

A provider with no keys has no adapter and is unavailable. Test keys only: no test calls a real provider.

## Routing

Each new attempt picks a gateway in `RoutingService`. An invoice that is not INR always goes to Stripe, using only the invoice's own currency (a country sent by the browser is ignored). An INR invoice goes to one of the enabled, healthy gateways that have an adapter, chosen at random by weight. The weights, the roll and the reason are stored on the attempt (`routing_snapshot`). A disabled gateway, a gateway marked down, or one with no adapter never gets a new attempt. An admin sets switches and weights in `/admin/gateways` (`PUT /gateways/:gateway`).

## Health

Health is recorded after every provider call, outside any payment transaction: three failures in a row is `degraded`, five is `down`, one success resets it. A down gateway is skipped for new attempts for 60 seconds after its last failure, then the next attempt is a probe: a success sets it healthy, a failure restarts the wait. Saving its settings in `/admin/gateways` also resets it.

## Webhooks

`POST /api/v1/webhooks/{stripe,razorpay,cashfree}` are public and unthrottled, and the signature is the only guard. Nothing is stored before it passes. A verified event is stored once (unique key), matched to an attempt by our own id first and the provider reference second, and applied in the same transaction. Rules: amount and currency must equal the attempt's (else the event is stored as `failed` with `amount_mismatch` and no money moves), a repeat changes nothing, a late success recovers a failed payment, a failure after a success is stale, a second success for a paid payment is kept as excess, and an unknown payment is stored as `unmatched`. Allocation never exceeds the amount due.

## Reconciliation

Reconcile asks the provider and runs the answer through the same processing a webhook uses, with the key `reconcile:<attempt>:<kind>`, so it is safe to repeat and a late real webhook becomes a normal repeat. It runs three ways: an admin or staff user presses Reconcile (`POST /payments/:id/reconcile`), a scheduled producer queues attempts pending past `RECONCILE_STALE_MINUTES`, and a retry reconciles an expired pending attempt first (so a customer is never charged twice by a guess).

## Refunds

A refund (`POST /refunds`, staff and admin) reserves the money at once: the cap is the attempt's amount minus what was refunded, and an excess refund is capped by the payment's excess. A background job asks the provider. The refund becomes `succeeded` or `failed` only from a verified refund event or the provider's immediate answer. On success the same amount moves from allocated to credited on the invoice and a credit note is issued, and the invoice becomes `credited` when fully credited.

## Background work

The outbox (`outbox_events`) holds jobs written in the caller's transaction. A worker polls every `OUTBOX_POLL_SECONDS`, claims due rows with `FOR UPDATE SKIP LOCKED` and a 60 second lease, runs the handler outside any transaction, and retries failures after 30 seconds, doubling up to 15 minutes. After `OUTBOX_MAX_ATTEMPTS` the job is dead and can be requeued from `/api/v1/outbox`.
