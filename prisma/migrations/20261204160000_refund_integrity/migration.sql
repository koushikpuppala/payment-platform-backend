-- Refund integrity (spec 0002, AC-13), found in review. Order matters: key, column, backfill, foreign key, CHECKs, triggers.

-- (a) The target of the new foreign key. An allocation's id is already unique, so this adds no restriction. It only
-- lets a refund point at an allocation of its own payment and invoice.
CREATE UNIQUE INDEX "allocation_id_payment_id_invoice_id_unique" ON "allocations"("id", "payment_id", "invoice_id");

-- (b) The link. Null for an excess refund, which reverses no allocation.
ALTER TABLE "refunds" ADD COLUMN "allocation_id" UUID;

-- (c) Backfill. A payment and an invoice have exactly one allocation (unique pair), so this is exact, not a guess.
-- A refund that reverses allocation with no allocation behind it stays null, and step (e) then fails on purpose.
UPDATE "refunds" AS r
SET "allocation_id" = a."id"
FROM "allocations" AS a
WHERE a."payment_id" = r."payment_id" AND a."invoice_id" = r."invoice_id" AND r."allocation_reversed_minor" > 0;

-- (d) The foreign key and its index. MATCH SIMPLE skips the key while allocation_id is null.
CREATE INDEX "refund_allocation_id_index" ON "refunds"("allocation_id");
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_allocation_id_payment_id_invoice_id_fkey" FOREIGN KEY ("allocation_id", "payment_id", "invoice_id") REFERENCES "allocations"("id", "payment_id", "invoice_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- (e) Hand written CHECKs (Prisma has no syntax for them).
-- A refund names its allocation exactly when it reverses allocation, so the key above cannot be skipped by a null.
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_allocation_link_check" CHECK (("allocation_reversed_minor" > 0) = ("allocation_id" IS NOT NULL));
-- Only a succeeded attempt can carry a refund counter. Refund creation raises this counter in the same transaction.
ALTER TABLE "payment_attempts" ADD CONSTRAINT "payment_attempts_refunded_needs_succeeded_check" CHECK ("status" = 'succeeded' OR "refunded_minor" = 0);

-- (f) Two triggers. Neither Prisma nor the drift check can see them, so test/dataModel.e2e-spec.ts checks pg_trigger.
-- The status is not placed inside a foreign key on purpose: a column of a unique index takes the stronger row lock when
-- it is updated, and that lock would conflict with the FOR KEY SHARE lock that child inserts take.

-- A credit note only for a succeeded refund. FOR KEY SHARE does not block a status update, and a succeeded refund
-- can never change again (the next trigger), so there is no race.
CREATE FUNCTION "credit_notes_refund_succeeded"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
	refund_status "RefundStatus";
BEGIN
	SELECT "status" INTO refund_status FROM "refunds" WHERE "id" = NEW."refund_id" FOR KEY SHARE;

	IF refund_status IS DISTINCT FROM 'succeeded' THEN
		RAISE EXCEPTION 'a credit note needs a succeeded refund (refund %)', NEW."refund_id"
			USING ERRCODE = '23514', CONSTRAINT = 'credit_notes_refund_succeeded_check';
	END IF;

	RETURN NEW;
END
$$;

CREATE TRIGGER "credit_notes_refund_succeeded" BEFORE INSERT OR UPDATE OF "refund_id" ON "credit_notes"
	FOR EACH ROW EXECUTE FUNCTION "credit_notes_refund_succeeded"();

-- A refund leaves `pending` once. After that its status never changes, so a failed refund can never stand under a
-- credit note. Writing the same status again is allowed.
CREATE FUNCTION "refunds_status_final"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	IF OLD."status" <> 'pending' AND NEW."status" IS DISTINCT FROM OLD."status" THEN
		RAISE EXCEPTION 'refund % is % and its status cannot change', OLD."id", OLD."status"
			USING ERRCODE = '23514', CONSTRAINT = 'refunds_status_final_check';
	END IF;

	RETURN NEW;
END
$$;

CREATE TRIGGER "refunds_status_final" BEFORE UPDATE OF "status" ON "refunds"
	FOR EACH ROW EXECUTE FUNCTION "refunds_status_final"();
