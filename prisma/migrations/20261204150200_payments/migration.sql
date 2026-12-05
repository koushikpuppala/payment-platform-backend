
-- CreateEnum
CREATE TYPE "IdempotencyStatus" AS ENUM ('in_progress', 'completed');

-- CreateEnum
CREATE TYPE "PaymentStatus" AS ENUM ('pending', 'paid', 'failed', 'cancelled');

-- CreateEnum
CREATE TYPE "AttemptStatus" AS ENUM ('created', 'pending', 'succeeded', 'failed', 'cancelled');

-- CreateEnum
CREATE TYPE "PaymentEventOutcome" AS ENUM ('applied', 'duplicate_state', 'stale', 'unmatched', 'failed');

-- CreateEnum
CREATE TYPE "RefundStatus" AS ENUM ('pending', 'succeeded', 'failed');

-- CreateEnum
CREATE TYPE "RefundReason" AS ENUM ('customer_request', 'excess_collection', 'other');

-- CreateTable
CREATE TABLE "allocations" (
    "id" UUID NOT NULL,
    "payment_id" UUID NOT NULL,
    "invoice_id" UUID NOT NULL,
    "currency" "Currency" NOT NULL,
    "amount_minor" BIGINT NOT NULL,
    "reversed_minor" BIGINT NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "allocations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "credit_notes" (
    "id" UUID NOT NULL,
    "number" SERIAL NOT NULL,
    "invoice_id" UUID NOT NULL,
    "refund_id" UUID NOT NULL,
    "currency" "Currency" NOT NULL,
    "amount_minor" BIGINT NOT NULL,
    "issued_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "credit_notes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "idempotency_keys" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "scope" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "request_hash" TEXT NOT NULL,
    "status" "IdempotencyStatus" NOT NULL DEFAULT 'completed',
    "resource_type" TEXT,
    "resource_id" UUID,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "idempotency_keys_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payments" (
    "id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "invoice_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "amount_minor" BIGINT NOT NULL,
    "currency" "Currency" NOT NULL,
    "status" "PaymentStatus" NOT NULL DEFAULT 'pending',
    "collected_minor" BIGINT NOT NULL DEFAULT 0,
    "excess_minor" BIGINT NOT NULL DEFAULT 0,
    "refunded_minor" BIGINT NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment_attempts" (
    "id" UUID NOT NULL,
    "payment_id" UUID NOT NULL,
    "attempt_number" INTEGER NOT NULL,
    "gateway" "Gateway" NOT NULL,
    "status" "AttemptStatus" NOT NULL DEFAULT 'created',
    "amount_minor" BIGINT NOT NULL,
    "currency" "Currency" NOT NULL,
    "provider_reference" TEXT,
    "checkout_data" JSONB,
    "refunded_minor" BIGINT NOT NULL DEFAULT 0,
    "routing_snapshot" JSONB NOT NULL,
    "failure_code" TEXT,
    "failure_message" TEXT,
    "started_at" TIMESTAMPTZ(3),
    "completed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payment_attempts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment_events" (
    "id" UUID NOT NULL,
    "gateway" "Gateway" NOT NULL,
    "dedupe_key" TEXT NOT NULL,
    "event_type" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "provider_event_at" TIMESTAMPTZ(3),
    "received_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processed_at" TIMESTAMPTZ(3),
    "outcome" "PaymentEventOutcome",
    "processing_error" TEXT,
    "payment_id" UUID,
    "attempt_id" UUID,
    "refund_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payment_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "refunds" (
    "id" UUID NOT NULL,
    "payment_id" UUID NOT NULL,
    "attempt_id" UUID NOT NULL,
    "invoice_id" UUID NOT NULL,
    "gateway" "Gateway" NOT NULL,
    "amount_minor" BIGINT NOT NULL,
    "currency" "Currency" NOT NULL,
    "status" "RefundStatus" NOT NULL DEFAULT 'pending',
    "reason" "RefundReason" NOT NULL,
    "allocation_reversed_minor" BIGINT NOT NULL DEFAULT 0,
    "excess_portion_minor" BIGINT NOT NULL DEFAULT 0,
    "provider_refund_id" TEXT,
    "requested_by_id" UUID NOT NULL,
    "failure_code" TEXT,
    "completed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "refunds_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "allocation_invoice_id_index" ON "allocations"("invoice_id");

-- CreateIndex
CREATE UNIQUE INDEX "allocation_payment_id_invoice_id_unique" ON "allocations"("payment_id", "invoice_id");

-- CreateIndex
CREATE INDEX "credit_note_invoice_id_index" ON "credit_notes"("invoice_id");

-- CreateIndex
CREATE UNIQUE INDEX "credit_note_number_unique" ON "credit_notes"("number");

-- CreateIndex
CREATE UNIQUE INDEX "credit_note_refund_id_unique" ON "credit_notes"("refund_id");

-- CreateIndex
CREATE INDEX "idempotency_key_expires_at_index" ON "idempotency_keys"("expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "idempotency_key_user_id_scope_key_unique" ON "idempotency_keys"("user_id", "scope", "key");

-- CreateIndex
CREATE INDEX "payment_invoice_id_index" ON "payments"("invoice_id");

-- CreateIndex
CREATE INDEX "payment_customer_id_created_at_index" ON "payments"("customer_id", "created_at");

-- CreateIndex
CREATE INDEX "payment_branch_id_status_created_at_index" ON "payments"("branch_id", "status", "created_at");

-- CreateIndex
CREATE INDEX "payment_branch_id_created_at_excess_index" ON "payments"("branch_id", "created_at") WHERE (excess_minor > 0);

-- CreateIndex
CREATE UNIQUE INDEX "payment_id_invoice_id_currency_unique" ON "payments"("id", "invoice_id", "currency");

-- CreateIndex
CREATE UNIQUE INDEX "payment_id_invoice_id_unique" ON "payments"("id", "invoice_id");

-- CreateIndex
CREATE UNIQUE INDEX "payment_id_amount_minor_currency_unique" ON "payments"("id", "amount_minor", "currency");

-- CreateIndex
CREATE UNIQUE INDEX "payment_invoice_id_live_unique" ON "payments"("invoice_id") WHERE (status = 'pending' OR status = 'failed');

-- CreateIndex
CREATE INDEX "payment_attempt_status_created_at_index" ON "payment_attempts"("status", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "payment_attempt_payment_id_attempt_number_unique" ON "payment_attempts"("payment_id", "attempt_number");

-- CreateIndex
CREATE UNIQUE INDEX "payment_attempt_gateway_provider_reference_unique" ON "payment_attempts"("gateway", "provider_reference");

-- CreateIndex
CREATE UNIQUE INDEX "payment_attempt_id_payment_id_unique" ON "payment_attempts"("id", "payment_id");

-- CreateIndex
CREATE UNIQUE INDEX "payment_attempt_id_payment_id_gateway_currency_unique" ON "payment_attempts"("id", "payment_id", "gateway", "currency");

-- CreateIndex
CREATE UNIQUE INDEX "payment_attempt_payment_id_in_flight_unique" ON "payment_attempts"("payment_id") WHERE (status = 'created' OR status = 'pending');

-- CreateIndex
CREATE INDEX "payment_event_payment_id_index" ON "payment_events"("payment_id");

-- CreateIndex
CREATE INDEX "payment_event_attempt_id_index" ON "payment_events"("attempt_id");

-- CreateIndex
CREATE INDEX "payment_event_refund_id_index" ON "payment_events"("refund_id");

-- CreateIndex
CREATE INDEX "payment_event_unprocessed_index" ON "payment_events"("received_at") WHERE (processed_at IS NULL);

-- CreateIndex
CREATE UNIQUE INDEX "payment_event_gateway_dedupe_key_unique" ON "payment_events"("gateway", "dedupe_key");

-- CreateIndex
CREATE INDEX "refund_payment_id_index" ON "refunds"("payment_id");

-- CreateIndex
CREATE INDEX "refund_attempt_id_index" ON "refunds"("attempt_id");

-- CreateIndex
CREATE INDEX "refund_invoice_id_index" ON "refunds"("invoice_id");

-- CreateIndex
CREATE INDEX "refund_requested_by_id_index" ON "refunds"("requested_by_id");

-- CreateIndex
CREATE INDEX "refund_status_created_at_index" ON "refunds"("status", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "refund_gateway_provider_refund_id_unique" ON "refunds"("gateway", "provider_refund_id");

-- CreateIndex
CREATE UNIQUE INDEX "refund_id_invoice_id_currency_allocation_reversed_minor_unique" ON "refunds"("id", "invoice_id", "currency", "allocation_reversed_minor");

-- AddForeignKey
ALTER TABLE "allocations" ADD CONSTRAINT "allocations_payment_id_invoice_id_currency_fkey" FOREIGN KEY ("payment_id", "invoice_id", "currency") REFERENCES "payments"("id", "invoice_id", "currency") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "allocations" ADD CONSTRAINT "allocations_invoice_id_fkey" FOREIGN KEY ("invoice_id") REFERENCES "invoices"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "credit_notes" ADD CONSTRAINT "credit_notes_invoice_id_fkey" FOREIGN KEY ("invoice_id") REFERENCES "invoices"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "credit_notes" ADD CONSTRAINT "credit_notes_refund_id_invoice_id_currency_amount_minor_fkey" FOREIGN KEY ("refund_id", "invoice_id", "currency", "amount_minor") REFERENCES "refunds"("id", "invoice_id", "currency", "allocation_reversed_minor") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "idempotency_keys" ADD CONSTRAINT "idempotency_keys_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "branches"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_invoice_id_customer_id_branch_id_currency_fkey" FOREIGN KEY ("invoice_id", "customer_id", "branch_id", "currency") REFERENCES "invoices"("id", "customer_id", "branch_id", "currency") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payment_attempts" ADD CONSTRAINT "payment_attempts_payment_id_amount_minor_currency_fkey" FOREIGN KEY ("payment_id", "amount_minor", "currency") REFERENCES "payments"("id", "amount_minor", "currency") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payment_events" ADD CONSTRAINT "payment_events_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payment_events" ADD CONSTRAINT "payment_events_attempt_id_payment_id_fkey" FOREIGN KEY ("attempt_id", "payment_id") REFERENCES "payment_attempts"("id", "payment_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payment_events" ADD CONSTRAINT "payment_events_refund_id_fkey" FOREIGN KEY ("refund_id") REFERENCES "refunds"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_attempt_id_payment_id_gateway_currency_fkey" FOREIGN KEY ("attempt_id", "payment_id", "gateway", "currency") REFERENCES "payment_attempts"("id", "payment_id", "gateway", "currency") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_payment_id_invoice_id_fkey" FOREIGN KEY ("payment_id", "invoice_id") REFERENCES "payments"("id", "invoice_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_invoice_id_fkey" FOREIGN KEY ("invoice_id") REFERENCES "invoices"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_requested_by_id_fkey" FOREIGN KEY ("requested_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;


-- Hand written (Prisma has no syntax for CHECK constraints). Spec 0002, AC-3 and AC-7.

-- Payments: positive amount, counters never negative, and a refund or an excess never exceeds what was collected.
ALTER TABLE "payments" ADD CONSTRAINT "payments_amount_minor_check" CHECK ("amount_minor" > 0);
ALTER TABLE "payments" ADD CONSTRAINT "payments_collected_minor_check" CHECK ("collected_minor" >= 0);
ALTER TABLE "payments" ADD CONSTRAINT "payments_excess_minor_check" CHECK ("excess_minor" >= 0);
ALTER TABLE "payments" ADD CONSTRAINT "payments_refunded_minor_check" CHECK ("refunded_minor" >= 0);
ALTER TABLE "payments" ADD CONSTRAINT "payments_refunded_within_collected_check" CHECK ("refunded_minor" <= "collected_minor");
ALTER TABLE "payments" ADD CONSTRAINT "payments_excess_within_collected_check" CHECK ("excess_minor" <= "collected_minor");

-- Attempts: numbered from 1, positive amount, and refunds never exceed the attempt amount.
ALTER TABLE "payment_attempts" ADD CONSTRAINT "payment_attempts_attempt_number_check" CHECK ("attempt_number" >= 1);
ALTER TABLE "payment_attempts" ADD CONSTRAINT "payment_attempts_amount_minor_check" CHECK ("amount_minor" > 0);
ALTER TABLE "payment_attempts" ADD CONSTRAINT "payment_attempts_refunded_minor_check" CHECK ("refunded_minor" >= 0);
ALTER TABLE "payment_attempts" ADD CONSTRAINT "payment_attempts_refunded_within_amount_check" CHECK ("refunded_minor" <= "amount_minor");

-- Events: an event that names an attempt also names its payment, so the composite key (attempt_id, payment_id) is
-- checked. Without this a null payment_id would skip the key.
ALTER TABLE "payment_events" ADD CONSTRAINT "payment_events_attempt_needs_payment_check" CHECK ("attempt_id" IS NULL OR "payment_id" IS NOT NULL);

-- Allocations: positive amount, and the reserved part never exceeds it.
ALTER TABLE "allocations" ADD CONSTRAINT "allocations_amount_minor_check" CHECK ("amount_minor" > 0);
ALTER TABLE "allocations" ADD CONSTRAINT "allocations_reversed_minor_check" CHECK ("reversed_minor" >= 0);
ALTER TABLE "allocations" ADD CONSTRAINT "allocations_reversed_within_amount_check" CHECK ("reversed_minor" <= "amount_minor");

-- Refunds: the split adds up to the amount and uses only one part, and the reason `excess_collection` is used exactly
-- when the refund takes money from the payment excess.
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_amount_minor_check" CHECK ("amount_minor" > 0);
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_allocation_reversed_minor_check" CHECK ("allocation_reversed_minor" >= 0);
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_excess_portion_minor_check" CHECK ("excess_portion_minor" >= 0);
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_split_adds_up_check" CHECK ("allocation_reversed_minor" + "excess_portion_minor" = "amount_minor");
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_one_part_only_check" CHECK ("allocation_reversed_minor" = 0 OR "excess_portion_minor" = 0);
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_excess_reason_check" CHECK (("reason" = 'excess_collection') = ("excess_portion_minor" > 0));

-- Credit notes: a positive amount.
ALTER TABLE "credit_notes" ADD CONSTRAINT "credit_notes_amount_minor_check" CHECK ("amount_minor" > 0);
