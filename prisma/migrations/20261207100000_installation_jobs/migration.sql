-- CreateEnum
CREATE TYPE "JobStatus" AS ENUM ('pending', 'assigned', 'completed', 'cancelled');

-- CreateEnum
CREATE TYPE "EvidenceKind" AS ENUM ('photo', 'signature', 'speed_test');

-- CreateEnum
CREATE TYPE "MaterialKind" AS ENUM ('device', 'material');

-- CreateEnum
CREATE TYPE "SubmissionOutcome" AS ENUM ('accepted', 'needs_review', 'rejected');

-- CreateTable
CREATE TABLE "installation_jobs" (
    "id" UUID NOT NULL,
    "service_reference_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "engineer_id" UUID,
    "status" "JobStatus" NOT NULL DEFAULT 'pending',
    "scheduled_for" TIMESTAMPTZ(3),
    "notes" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "completed_at" TIMESTAMPTZ(3),
    "cancelled_at" TIMESTAMPTZ(3),
    "cancel_reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "installation_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "job_evidence" (
    "id" UUID NOT NULL,
    "submission_id" UUID NOT NULL,
    "kind" "EvidenceKind" NOT NULL,
    "storage_key" TEXT NOT NULL,
    "sha256" CHAR(64) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "job_evidence_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "job_materials" (
    "id" UUID NOT NULL,
    "submission_id" UUID NOT NULL,
    "kind" "MaterialKind" NOT NULL,
    "sku" TEXT NOT NULL,
    "serial_number" TEXT,
    "quantity" INTEGER NOT NULL DEFAULT 1,
    "installed" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "job_materials_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "job_submissions" (
    "id" UUID NOT NULL,
    "job_id" UUID NOT NULL,
    "client_submission_id" UUID NOT NULL,
    "engineer_id" UUID NOT NULL,
    "base_version" INTEGER NOT NULL,
    "completed_on_device_at" TIMESTAMPTZ(3) NOT NULL,
    "outcome" "SubmissionOutcome" NOT NULL,
    "conflict_reason" TEXT,
    "resolved_by" UUID,
    "resolved_at" TIMESTAMPTZ(3),
    "resolution_note" TEXT,
    "notes" TEXT,
    "received_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "job_submissions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "installation_job_engineer_id_status_scheduled_for_index" ON "installation_jobs"("engineer_id", "status", "scheduled_for");

-- CreateIndex
CREATE INDEX "installation_job_branch_id_status_scheduled_for_id_index" ON "installation_jobs"("branch_id", "status", "scheduled_for", "id");

-- CreateIndex
CREATE INDEX "installation_job_customer_id_index" ON "installation_jobs"("customer_id");

-- CreateIndex
CREATE UNIQUE INDEX "installation_job_service_reference_id_open_unique" ON "installation_jobs"("service_reference_id") WHERE (status = 'pending' OR status = 'assigned');

-- CreateIndex
CREATE UNIQUE INDEX "job_evidence_submission_id_storage_key_unique" ON "job_evidence"("submission_id", "storage_key");

-- CreateIndex
CREATE INDEX "job_material_submission_id_index" ON "job_materials"("submission_id");

-- CreateIndex
CREATE UNIQUE INDEX "job_material_installed_serial_unique" ON "job_materials"("serial_number") WHERE (kind = 'device' AND installed = true);

-- CreateIndex
CREATE INDEX "job_submission_job_id_received_at_index" ON "job_submissions"("job_id", "received_at");

-- CreateIndex
CREATE INDEX "job_submission_review_index" ON "job_submissions"("received_at") WHERE (outcome = 'needs_review');

-- CreateIndex
CREATE UNIQUE INDEX "job_submission_client_submission_id_unique" ON "job_submissions"("client_submission_id");

-- CreateIndex
CREATE UNIQUE INDEX "job_submission_job_id_accepted_unique" ON "job_submissions"("job_id") WHERE (outcome = 'accepted');

-- AddForeignKey
ALTER TABLE "installation_jobs" ADD CONSTRAINT "installation_jobs_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "installation_jobs" ADD CONSTRAINT "installation_jobs_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "branches"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "installation_jobs" ADD CONSTRAINT "installation_jobs_engineer_id_fkey" FOREIGN KEY ("engineer_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "installation_jobs" ADD CONSTRAINT "installation_jobs_service_reference_id_customer_id_fkey" FOREIGN KEY ("service_reference_id", "customer_id") REFERENCES "service_references"("id", "customer_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "job_evidence" ADD CONSTRAINT "job_evidence_submission_id_fkey" FOREIGN KEY ("submission_id") REFERENCES "job_submissions"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "job_materials" ADD CONSTRAINT "job_materials_submission_id_fkey" FOREIGN KEY ("submission_id") REFERENCES "job_submissions"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "job_submissions" ADD CONSTRAINT "job_submissions_job_id_fkey" FOREIGN KEY ("job_id") REFERENCES "installation_jobs"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "job_submissions" ADD CONSTRAINT "job_submissions_engineer_id_fkey" FOREIGN KEY ("engineer_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "job_submissions" ADD CONSTRAINT "job_submissions_resolved_by_fkey" FOREIGN KEY ("resolved_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;


-- Hand written CHECKs (see the comments in the schema files).
ALTER TABLE "installation_jobs"
  ADD CONSTRAINT "installation_jobs_version_positive" CHECK ("version" > 0),
  ADD CONSTRAINT "installation_jobs_completed_has_time" CHECK ("status" <> 'completed' OR "completed_at" IS NOT NULL),
  ADD CONSTRAINT "installation_jobs_cancelled_has_reason" CHECK ("status" <> 'cancelled' OR ("cancelled_at" IS NOT NULL AND "cancel_reason" IS NOT NULL)),
  ADD CONSTRAINT "installation_jobs_assigned_has_engineer" CHECK ("status" <> 'assigned' OR "engineer_id" IS NOT NULL);

ALTER TABLE "job_submissions"
  ADD CONSTRAINT "job_submissions_base_version_positive" CHECK ("base_version" > 0),
  ADD CONSTRAINT "job_submissions_review_has_reason" CHECK ("outcome" <> 'needs_review' OR "conflict_reason" IS NOT NULL),
  ADD CONSTRAINT "job_submissions_resolved_together" CHECK (("resolved_by" IS NULL) = ("resolved_at" IS NULL));

ALTER TABLE "job_materials"
  ADD CONSTRAINT "job_materials_quantity_positive" CHECK ("quantity" > 0),
  ADD CONSTRAINT "job_materials_device_has_serial" CHECK ("kind" <> 'device' OR ("serial_number" IS NOT NULL AND "quantity" = 1));

ALTER TABLE "job_evidence"
  ADD CONSTRAINT "job_evidence_sha256_hex" CHECK ("sha256" ~ '^[0-9a-f]{64}$');
