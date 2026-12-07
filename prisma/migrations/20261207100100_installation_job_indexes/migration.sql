-- Every foreign key column starts an index (a delete or a join on it would otherwise scan the table).
-- CreateIndex
CREATE INDEX "installation_job_service_reference_id_index" ON "installation_jobs"("service_reference_id");

-- CreateIndex
CREATE INDEX "job_submission_engineer_id_index" ON "job_submissions"("engineer_id");
