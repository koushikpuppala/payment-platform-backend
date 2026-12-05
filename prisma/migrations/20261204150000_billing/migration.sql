
-- CreateEnum
CREATE TYPE "InvoiceStatus" AS ENUM ('open', 'paid', 'void', 'credited');

-- CreateTable
CREATE TABLE "customers" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "phone" TEXT,
    "billing_country" CHAR(2),
    "billing_country_verified_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "customers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "invoices" (
    "id" UUID NOT NULL,
    "number" TEXT NOT NULL,
    "customer_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "service_reference_id" UUID,
    "currency" "Currency" NOT NULL,
    "total_minor" BIGINT NOT NULL,
    "allocated_minor" BIGINT NOT NULL DEFAULT 0,
    "credited_minor" BIGINT NOT NULL DEFAULT 0,
    "status" "InvoiceStatus" NOT NULL DEFAULT 'open',
    "issued_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "due_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "invoices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "invoice_items" (
    "id" UUID NOT NULL,
    "invoice_id" UUID NOT NULL,
    "description" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "unit_amount_minor" BIGINT NOT NULL,
    "amount_minor" BIGINT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "invoice_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "service_references" (
    "id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "service_references_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "customer_user_id_unique" ON "customers"("user_id");

-- CreateIndex
CREATE INDEX "invoice_customer_id_issued_at_index" ON "invoices"("customer_id", "issued_at");

-- CreateIndex
CREATE INDEX "invoice_branch_id_status_index" ON "invoices"("branch_id", "status");

-- CreateIndex
CREATE INDEX "invoice_service_reference_id_index" ON "invoices"("service_reference_id");

-- CreateIndex
CREATE UNIQUE INDEX "invoice_number_unique" ON "invoices"("number");

-- CreateIndex
CREATE UNIQUE INDEX "invoice_id_customer_id_branch_id_currency_unique" ON "invoices"("id", "customer_id", "branch_id", "currency");

-- CreateIndex
CREATE INDEX "invoice_item_invoice_id_index" ON "invoice_items"("invoice_id");

-- CreateIndex
CREATE UNIQUE INDEX "service_reference_customer_id_code_unique" ON "service_references"("customer_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "service_reference_id_customer_id_unique" ON "service_references"("id", "customer_id");

-- AddForeignKey
ALTER TABLE "customers" ADD CONSTRAINT "customers_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "branches"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_service_reference_id_customer_id_fkey" FOREIGN KEY ("service_reference_id", "customer_id") REFERENCES "service_references"("id", "customer_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "invoice_items" ADD CONSTRAINT "invoice_items_invoice_id_fkey" FOREIGN KEY ("invoice_id") REFERENCES "invoices"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "service_references" ADD CONSTRAINT "service_references_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;


-- Hand written (Prisma has no syntax for CHECK constraints). Spec 0002, AC-3 and AC-7.

-- A billing country is two capital letters (ISO 3166 alpha 2).
ALTER TABLE "customers" ADD CONSTRAINT "customers_billing_country_check" CHECK ("billing_country" ~ '^[A-Z]{2}$');

-- The invoice counters. The database refuses to over allocate, whatever the service does.
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_total_minor_check" CHECK ("total_minor" > 0);
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_allocated_minor_check" CHECK ("allocated_minor" >= 0);
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_credited_minor_check" CHECK ("credited_minor" >= 0);
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_allocated_credited_within_total_check" CHECK ("allocated_minor" + "credited_minor" <= "total_minor");

-- An item adds up: its amount is its quantity times its unit price.
ALTER TABLE "invoice_items" ADD CONSTRAINT "invoice_items_quantity_check" CHECK ("quantity" > 0);
ALTER TABLE "invoice_items" ADD CONSTRAINT "invoice_items_unit_amount_minor_check" CHECK ("unit_amount_minor" >= 0);
ALTER TABLE "invoice_items" ADD CONSTRAINT "invoice_items_amount_minor_check" CHECK ("amount_minor" = "quantity" * "unit_amount_minor");
