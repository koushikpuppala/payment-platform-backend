
-- CreateEnum
CREATE TYPE "GatewayHealthStatus" AS ENUM ('healthy', 'degraded', 'down');

-- CreateEnum
CREATE TYPE "OutboxStatus" AS ENUM ('pending', 'sent', 'dead');

-- AlterTable
-- Edited by hand: the old column held UTC wall clock time without a zone, so say so. Without USING, Postgres would
-- read the existing rows in the session time zone.
ALTER TABLE "audit_logs" ALTER COLUMN "created_at" SET DATA TYPE TIMESTAMPTZ(3) USING "created_at" AT TIME ZONE 'UTC';

-- CreateTable
CREATE TABLE "gateway_configs" (
    "id" UUID NOT NULL,
    "gateway" "Gateway" NOT NULL,
    "enabled" BOOLEAN NOT NULL,
    "weight" INTEGER NOT NULL,
    "updated_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "gateway_configs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "gateway_health" (
    "id" UUID NOT NULL,
    "gateway" "Gateway" NOT NULL,
    "status" "GatewayHealthStatus" NOT NULL DEFAULT 'healthy',
    "consecutive_failures" INTEGER NOT NULL DEFAULT 0,
    "last_success_at" TIMESTAMPTZ(3),
    "last_failure_at" TIMESTAMPTZ(3),
    "last_error_code" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "gateway_health_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "outbox_events" (
    "id" UUID NOT NULL,
    "type" TEXT NOT NULL,
    "aggregate_type" TEXT NOT NULL,
    "aggregate_id" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "status" "OutboxStatus" NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "available_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sent_at" TIMESTAMPTZ(3),
    "last_error" TEXT,
    "request_id" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "outbox_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "gateway_config_updated_by_id_index" ON "gateway_configs"("updated_by_id");

-- CreateIndex
CREATE UNIQUE INDEX "gateway_config_gateway_unique" ON "gateway_configs"("gateway");

-- CreateIndex
CREATE UNIQUE INDEX "gateway_health_gateway_unique" ON "gateway_health"("gateway");

-- CreateIndex
CREATE INDEX "outbox_event_pending_available_at_index" ON "outbox_events"("available_at") WHERE (status = 'pending');

-- AddForeignKey
ALTER TABLE "gateway_configs" ADD CONSTRAINT "gateway_configs_updated_by_id_fkey" FOREIGN KEY ("updated_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;


-- Hand written (Prisma has no syntax for CHECK constraints). Spec 0002, AC-7.

-- A weight is a percentage, and an enabled gateway must receive some traffic.
ALTER TABLE "gateway_configs" ADD CONSTRAINT "gateway_configs_weight_check" CHECK ("weight" BETWEEN 0 AND 100);
ALTER TABLE "gateway_configs" ADD CONSTRAINT "gateway_configs_enabled_needs_weight_check" CHECK (NOT "enabled" OR "weight" > 0);
