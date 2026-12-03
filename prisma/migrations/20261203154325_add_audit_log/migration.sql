-- CreateEnum
CREATE TYPE "AuditAction" AS ENUM ('create', 'update', 'delete');

-- CreateTable
CREATE TABLE "audit_logs" (
    "id" UUID NOT NULL,
    "action" "AuditAction" NOT NULL,
    "entity" TEXT NOT NULL,
    "entity_id" TEXT NOT NULL,
    "old_data" JSONB,
    "new_data" JSONB,
    "actor" TEXT,
    "ip_address" TEXT,
    "user_agent" TEXT,
    "request_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "audit_log_created_at_index" ON "audit_logs"("created_at");

-- CreateIndex
CREATE INDEX "audit_log_request_id_index" ON "audit_logs"("request_id");

-- CreateIndex
CREATE INDEX "audit_log_actor_index" ON "audit_logs"("actor");

-- CreateIndex
CREATE INDEX "audit_log_entity_index" ON "audit_logs"("entity", "entity_id");
