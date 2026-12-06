-- Subscription and field service platform: core schema (PostgreSQL 14 or newer).
--
-- This is the design for the whole scenario in the assignment. The running repository implements Option A (payment
-- handling): its tables are the real migrations in prisma/migrations, and they match the invoices, payments,
-- payment_events, allocations, refunds, users, roles, branches, customers, audit_logs, idempotency_keys and
-- outbox_events tables below in meaning (see docs/submission/README.md, section "What is built and what is designed").
-- The plan, service, address, installation and support tables are design only.
--
-- Run it on an empty database:   psql -v ON_ERROR_STOP=1 -f schema-full-design.sql
-- Prove the constraints work:    psql -v ON_ERROR_STOP=1 -f schema-checks.sql
--
-- Rules the schema enforces on its own, so a bug in the application shows up as a database error:
--   1. A service is `active` only with both verifications or an approved override (services_active_needs_checks).
--   2. A service, job or invoice always belongs to the same branch as its customer (composite foreign keys).
--   3. A service address always belongs to the same customer as the service (composite foreign key).
--   4. A webhook event and a client submission are each stored once (unique keys), so repeats cannot apply twice.
--   5. Plan versions never change, a service keeps the terms it was sold with, and the audit log is append only.
--   6. Money is bigint minor units, never negative, and allocations can never exceed what was collected or what is owed.

BEGIN;

CREATE TYPE currency AS ENUM ('INR', 'USD');

-- ---------------------------------------------------------------------------------------------------------------
-- Access: branches, roles, permissions, users
-- ---------------------------------------------------------------------------------------------------------------

CREATE TABLE branches (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code        text NOT NULL UNIQUE CHECK (code ~ '^[A-Z0-9_-]{2,20}$'),
  name        text NOT NULL,
  active      boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE roles (
  id    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name  text NOT NULL UNIQUE      -- customer, office, engineer, branch_manager, admin
);

CREATE TABLE permissions (
  key  text PRIMARY KEY           -- for example customers.read, jobs.complete, services.override_activation
);

CREATE TABLE role_permissions (
  role_id         uuid NOT NULL REFERENCES roles (id) ON DELETE CASCADE,
  permission_key  text NOT NULL REFERENCES permissions (key) ON DELETE CASCADE,
  PRIMARY KEY (role_id, permission_key)
);

CREATE TABLE users (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email             text NOT NULL,
  password_hash     text NOT NULL,                       -- Argon2id, never the password
  name              text NOT NULL,
  role_id           uuid NOT NULL REFERENCES roles (id),
  status            text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  failed_logins     int NOT NULL DEFAULT 0 CHECK (failed_logins >= 0),
  locked_until      timestamptz,
  email_verified_at timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_email_lower_key ON users (lower(email));

-- A staff member or engineer sees only the branches listed here. Admin sees all and needs no rows.
CREATE TABLE user_branches (
  user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  branch_id  uuid NOT NULL REFERENCES branches (id),
  PRIMARY KEY (user_id, branch_id)
);
CREATE INDEX user_branches_branch_idx ON user_branches (branch_id);

-- ---------------------------------------------------------------------------------------------------------------
-- Customers and addresses
-- ---------------------------------------------------------------------------------------------------------------

CREATE TABLE customers (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id  uuid NOT NULL REFERENCES branches (id),
  user_id    uuid UNIQUE REFERENCES users (id),          -- the portal login, when the customer has one
  name       text NOT NULL,
  email      text,
  phone      text,
  status     text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'closed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, branch_id)                                  -- target of the composite keys that pin the branch
);
CREATE INDEX customers_branch_created_idx ON customers (branch_id, created_at DESC, id DESC);
CREATE INDEX customers_phone_idx ON customers (branch_id, phone);

-- One customer, many addresses. A service points at one address, so changing one service never touches another.
CREATE TABLE service_addresses (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id  uuid NOT NULL REFERENCES customers (id),
  label        text NOT NULL,                             -- Home, Shop, Warehouse
  line1        text NOT NULL,
  line2        text,
  city         text NOT NULL,
  postal_code  text NOT NULL,
  latitude     numeric(9, 6) CHECK (latitude BETWEEN -90 AND 90),
  longitude    numeric(9, 6) CHECK (longitude BETWEEN -180 AND 180),
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, customer_id)
);
CREATE INDEX service_addresses_customer_idx ON service_addresses (customer_id);

-- ---------------------------------------------------------------------------------------------------------------
-- Plans: versioned, so a price or benefit change never rewrites an existing subscription
-- ---------------------------------------------------------------------------------------------------------------

CREATE TABLE plans (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code        text NOT NULL UNIQUE,
  name        text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE plan_versions (
  id                        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plan_id                   uuid NOT NULL REFERENCES plans (id),
  version                   int NOT NULL CHECK (version > 0),
  price_minor               bigint NOT NULL CHECK (price_minor >= 0),
  currency                  currency NOT NULL,
  billing_period            text NOT NULL CHECK (billing_period IN ('monthly', 'quarterly', 'yearly')),
  benefits                  jsonb NOT NULL DEFAULT '{}'::jsonb,
  requires_installation     boolean NOT NULL DEFAULT true,
  -- What must be paid before activation. A business decision, see "Open questions" in the README.
  activation_payment_rule   text NOT NULL DEFAULT 'first_invoice_paid'
                            CHECK (activation_payment_rule IN ('first_invoice_paid', 'deposit_paid', 'none')),
  valid_from                timestamptz NOT NULL DEFAULT now(),
  valid_to                  timestamptz,
  UNIQUE (plan_id, version),
  CHECK (valid_to IS NULL OR valid_to > valid_from)
);

-- A published plan version is frozen. The only allowed change is closing it with valid_to.
CREATE FUNCTION plan_versions_frozen() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'plan versions cannot be deleted' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF (NEW.plan_id, NEW.version, NEW.price_minor, NEW.currency, NEW.billing_period, NEW.benefits,
      NEW.requires_installation, NEW.activation_payment_rule, NEW.valid_from)
     IS DISTINCT FROM
     (OLD.plan_id, OLD.version, OLD.price_minor, OLD.currency, OLD.billing_period, OLD.benefits,
      OLD.requires_installation, OLD.activation_payment_rule, OLD.valid_from) THEN
    RAISE EXCEPTION 'a plan version is frozen: publish a new version instead' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER plan_versions_frozen_trg BEFORE UPDATE OR DELETE ON plan_versions
  FOR EACH ROW EXECUTE FUNCTION plan_versions_frozen();

-- ---------------------------------------------------------------------------------------------------------------
-- Services (a customer's subscription at one address) and the terms they were sold with
-- ---------------------------------------------------------------------------------------------------------------

CREATE TABLE services (
  id                        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id               uuid NOT NULL,
  branch_id                 uuid NOT NULL,
  address_id                uuid NOT NULL,
  plan_version_id           uuid NOT NULL REFERENCES plan_versions (id),
  status                    text NOT NULL DEFAULT 'pending_installation'
                            CHECK (status IN ('pending_installation', 'ready_to_activate', 'active',
                                              'suspended', 'cancelled', 'terminated')),
  installation_verified_at  timestamptz,
  payment_verified_at       timestamptz,
  override_id               uuid,                          -- foreign key added below (the tables refer to each other)
  activated_at              timestamptz,
  version                   int NOT NULL DEFAULT 1,        -- optimistic concurrency: every change adds one
  created_by                uuid NOT NULL REFERENCES users (id),
  created_at                timestamptz NOT NULL DEFAULT now(),
  updated_at                timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, branch_id),
  -- the service is in the same branch as its customer, and its address belongs to the same customer
  FOREIGN KEY (customer_id, branch_id) REFERENCES customers (id, branch_id),
  FOREIGN KEY (address_id, customer_id) REFERENCES service_addresses (id, customer_id),
  -- THE activation rule: no active service without installation and payment, unless an override row exists.
  CONSTRAINT services_active_needs_checks CHECK (
    status NOT IN ('active', 'suspended', 'terminated')
    OR activated_at IS NOT NULL
       AND (override_id IS NOT NULL
            OR (installation_verified_at IS NOT NULL AND payment_verified_at IS NOT NULL))
  ),
  CONSTRAINT services_ready_needs_checks CHECK (
    status <> 'ready_to_activate'
    OR installation_verified_at IS NOT NULL AND payment_verified_at IS NOT NULL
  )
);
CREATE INDEX services_customer_idx ON services (customer_id);
CREATE INDEX services_branch_status_idx ON services (branch_id, status, created_at DESC, id DESC);
CREATE INDEX services_address_idx ON services (address_id);

-- The terms copied at purchase. Never updated: a later change is a row in service_terms_changes.
CREATE TABLE service_terms (
  service_id       uuid PRIMARY KEY REFERENCES services (id),
  plan_version_id  uuid NOT NULL REFERENCES plan_versions (id),
  price_minor      bigint NOT NULL CHECK (price_minor >= 0),
  currency         currency NOT NULL,
  billing_period   text NOT NULL,
  benefits         jsonb NOT NULL,
  recorded_at      timestamptz NOT NULL DEFAULT now()
);

CREATE FUNCTION service_terms_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'sold terms are never rewritten: record a change in service_terms_changes'
    USING ERRCODE = 'integrity_constraint_violation';
END $$;
CREATE TRIGGER service_terms_immutable_trg BEFORE UPDATE OR DELETE ON service_terms
  FOR EACH ROW EXECUTE FUNCTION service_terms_immutable();

-- An explicit, approved change of price or benefits for one service. Nothing else may change what it pays.
CREATE TABLE service_terms_changes (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  service_id       uuid NOT NULL REFERENCES services (id),
  effective_from   timestamptz NOT NULL,
  price_minor      bigint CHECK (price_minor >= 0),
  benefits         jsonb,
  reason           text NOT NULL CHECK (length(reason) >= 10),
  requested_by     uuid NOT NULL REFERENCES users (id),
  approved_by      uuid NOT NULL REFERENCES users (id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  CHECK (requested_by <> approved_by),
  CHECK (price_minor IS NOT NULL OR benefits IS NOT NULL)
);
CREATE INDEX service_terms_changes_service_idx ON service_terms_changes (service_id, effective_from DESC);

-- What a service pays and gets right now: the sold terms with the latest change that has started applied on top.
CREATE VIEW current_service_terms AS
SELECT t.service_id,
       COALESCE(c.price_minor, t.price_minor) AS price_minor,
       t.currency,
       t.billing_period,
       COALESCE(c.benefits, t.benefits)       AS benefits,
       c.id                                   AS applied_change_id
FROM service_terms t
LEFT JOIN LATERAL (
  SELECT * FROM service_terms_changes x
  WHERE x.service_id = t.service_id AND x.effective_from <= now()
  ORDER BY x.effective_from DESC, x.created_at DESC
  LIMIT 1
) c ON true;

-- The explicit, approved exception to the activation rule.
CREATE TABLE activation_overrides (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  service_id    uuid NOT NULL UNIQUE REFERENCES services (id),
  waives        text[] NOT NULL CHECK (waives <> '{}' AND waives <@ ARRAY['installation', 'payment']),
  reason        text NOT NULL CHECK (length(reason) >= 10),
  requested_by  uuid NOT NULL REFERENCES users (id),
  approved_by   uuid NOT NULL REFERENCES users (id),   -- a different person, holding services.override_activation
  created_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (requested_by <> approved_by)
);
ALTER TABLE services
  ADD CONSTRAINT services_override_fk FOREIGN KEY (override_id) REFERENCES activation_overrides (id)
  DEFERRABLE INITIALLY DEFERRED;

-- ---------------------------------------------------------------------------------------------------------------
-- Installation jobs and what the engineer sends back (possibly late, possibly twice)
-- ---------------------------------------------------------------------------------------------------------------

CREATE TABLE installation_jobs (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  service_id     uuid NOT NULL,
  branch_id      uuid NOT NULL,
  engineer_id    uuid REFERENCES users (id),
  status         text NOT NULL DEFAULT 'pending'
                 CHECK (status IN ('pending', 'assigned', 'in_progress', 'completed', 'cancelled')),
  scheduled_for  timestamptz,
  version        int NOT NULL DEFAULT 1,               -- the engineer's app remembers this as base_version
  completed_at   timestamptz,
  cancelled_at   timestamptz,
  cancel_reason  text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, branch_id),
  FOREIGN KEY (service_id, branch_id) REFERENCES services (id, branch_id),
  CHECK (status <> 'completed' OR completed_at IS NOT NULL),
  CHECK (status <> 'cancelled' OR (cancelled_at IS NOT NULL AND cancel_reason IS NOT NULL)),
  CHECK (status NOT IN ('assigned', 'in_progress') OR engineer_id IS NOT NULL)
);
-- At most one job in flight per service.
CREATE UNIQUE INDEX installation_jobs_one_open_per_service
  ON installation_jobs (service_id) WHERE status IN ('pending', 'assigned', 'in_progress');
CREATE INDEX installation_jobs_engineer_idx ON installation_jobs (engineer_id, status, scheduled_for);
CREATE INDEX installation_jobs_branch_status_idx ON installation_jobs (branch_id, status, scheduled_for, id);

-- Every attempt to complete a job is stored, accepted or not. client_submission_id is made by the device, once per
-- completion, and reused on every retry, so a repeated upload finds the first answer instead of completing twice.
CREATE TABLE job_submissions (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id                uuid NOT NULL REFERENCES installation_jobs (id),
  client_submission_id  uuid NOT NULL UNIQUE,
  engineer_id           uuid NOT NULL REFERENCES users (id),
  base_version          int NOT NULL CHECK (base_version > 0),
  completed_on_device_at timestamptz NOT NULL,           -- the device clock, informational only
  received_at           timestamptz NOT NULL DEFAULT now(),
  outcome               text NOT NULL CHECK (outcome IN ('accepted', 'needs_review', 'rejected')),
  conflict_reason       text,
  resolved_by           uuid REFERENCES users (id),
  resolved_at           timestamptz,
  notes                 text,
  CHECK (outcome <> 'needs_review' OR conflict_reason IS NOT NULL),
  CHECK ((resolved_by IS NULL) = (resolved_at IS NULL))
);
-- Only one submission can ever complete a job.
CREATE UNIQUE INDEX job_submissions_one_accepted_per_job ON job_submissions (job_id) WHERE outcome = 'accepted';
CREATE INDEX job_submissions_job_idx ON job_submissions (job_id, received_at);
CREATE INDEX job_submissions_review_idx ON job_submissions (received_at) WHERE outcome = 'needs_review';

CREATE TABLE job_materials (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  submission_id  uuid NOT NULL REFERENCES job_submissions (id),
  kind           text NOT NULL CHECK (kind IN ('device', 'material')),
  sku            text NOT NULL,
  serial_number  text,
  quantity       int NOT NULL DEFAULT 1 CHECK (quantity > 0),
  CHECK (kind <> 'device' OR (serial_number IS NOT NULL AND quantity = 1))
);
-- A device serial number is installed at one place at a time.
CREATE UNIQUE INDEX job_materials_device_serial_key ON job_materials (serial_number) WHERE kind = 'device';
CREATE INDEX job_materials_submission_idx ON job_materials (submission_id);

CREATE TABLE job_evidence (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  submission_id  uuid NOT NULL REFERENCES job_submissions (id),
  kind           text NOT NULL CHECK (kind IN ('photo', 'signature', 'speed_test')),
  storage_key    text NOT NULL UNIQUE,                  -- object storage key, never a public URL
  sha256         text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  content_type   text NOT NULL,
  size_bytes     bigint NOT NULL CHECK (size_bytes BETWEEN 1 AND 10485760),
  captured_at    timestamptz NOT NULL
);
CREATE INDEX job_evidence_submission_idx ON job_evidence (submission_id);

-- ---------------------------------------------------------------------------------------------------------------
-- Invoices, payments, callbacks, allocation (the part built in this repository, Option A)
-- ---------------------------------------------------------------------------------------------------------------

CREATE TABLE invoices (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  number           text NOT NULL UNIQUE,
  customer_id      uuid NOT NULL,
  branch_id        uuid NOT NULL,
  service_id       uuid REFERENCES services (id),
  currency         currency NOT NULL,
  total_minor      bigint NOT NULL CHECK (total_minor > 0),
  allocated_minor  bigint NOT NULL DEFAULT 0 CHECK (allocated_minor >= 0),
  status           text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'paid', 'void')),
  issued_at        timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (customer_id, branch_id) REFERENCES customers (id, branch_id),
  CONSTRAINT invoices_not_over_allocated CHECK (allocated_minor <= total_minor),
  CONSTRAINT invoices_paid_means_fully_allocated CHECK (status <> 'paid' OR allocated_minor = total_minor)
);
CREATE INDEX invoices_customer_idx ON invoices (customer_id, issued_at DESC);
CREATE INDEX invoices_branch_status_idx ON invoices (branch_id, status, issued_at DESC);
CREATE INDEX invoices_service_idx ON invoices (service_id);

CREATE TABLE payments (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id       uuid NOT NULL REFERENCES invoices (id),
  customer_id      uuid NOT NULL REFERENCES customers (id),
  currency         currency NOT NULL,
  amount_minor     bigint NOT NULL CHECK (amount_minor > 0),
  collected_minor  bigint NOT NULL DEFAULT 0 CHECK (collected_minor >= 0),
  allocated_minor  bigint NOT NULL DEFAULT 0 CHECK (allocated_minor >= 0),
  status           text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'failed', 'cancelled')),
  created_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT payments_not_over_allocated CHECK (allocated_minor <= collected_minor)
);
-- One live payment per invoice, even if two requests race with different keys.
CREATE UNIQUE INDEX payments_one_pending_per_invoice ON payments (invoice_id) WHERE status = 'pending';
CREATE INDEX payments_invoice_idx ON payments (invoice_id);
CREATE INDEX payments_customer_idx ON payments (customer_id, created_at DESC);

-- Every verified callback. The unique keys make a repeated delivery a no-op instead of a second payment.
CREATE TABLE payment_events (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id          uuid REFERENCES payments (id),     -- null while the event is unmatched
  gateway             text NOT NULL CHECK (gateway IN ('stripe', 'razorpay', 'cashfree')),
  provider_event_id   text NOT NULL,                     -- the provider's id, or a hash of the signed body when it has none
  kind                text NOT NULL,
  outcome             text NOT NULL CHECK (outcome IN ('applied', 'duplicate_state', 'stale', 'failed', 'unmatched')),
  processing_error    text,
  received_at         timestamptz NOT NULL DEFAULT now(),
  processed_at        timestamptz,
  UNIQUE (gateway, provider_event_id)
);
CREATE INDEX payment_events_payment_idx ON payment_events (payment_id, received_at);

CREATE TABLE allocations (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id    uuid NOT NULL REFERENCES payments (id),
  invoice_id    uuid NOT NULL REFERENCES invoices (id),
  amount_minor  bigint NOT NULL CHECK (amount_minor > 0),
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (payment_id, invoice_id)                          -- one allocation per pair: a replay cannot add a second
);
CREATE INDEX allocations_invoice_idx ON allocations (invoice_id);

-- ---------------------------------------------------------------------------------------------------------------
-- Basic support
-- ---------------------------------------------------------------------------------------------------------------

CREATE TABLE support_tickets (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id  uuid NOT NULL,
  branch_id    uuid NOT NULL,
  service_id   uuid,
  subject      text NOT NULL CHECK (length(subject) BETWEEN 3 AND 200),
  body         text NOT NULL CHECK (length(body) <= 5000),
  status       text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'resolved', 'closed')),
  priority     text NOT NULL DEFAULT 'normal' CHECK (priority IN ('low', 'normal', 'high')),
  assigned_to  uuid REFERENCES users (id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (customer_id, branch_id) REFERENCES customers (id, branch_id),
  FOREIGN KEY (service_id, branch_id) REFERENCES services (id, branch_id)
);
CREATE INDEX support_tickets_branch_status_idx ON support_tickets (branch_id, status, created_at DESC, id DESC);
CREATE INDEX support_tickets_customer_idx ON support_tickets (customer_id);

-- ---------------------------------------------------------------------------------------------------------------
-- Audit, idempotency, background jobs
-- ---------------------------------------------------------------------------------------------------------------

CREATE TABLE audit_logs (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor       text NOT NULL,                       -- user:<id>, webhook:<gateway>, reconcile, system
  action      text NOT NULL,
  entity      text NOT NULL,
  entity_id   text NOT NULL,
  branch_id   uuid,
  old_data    jsonb,                               -- sensitive fields are redacted before they get here
  new_data    jsonb,
  request_id  text,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_logs_entity_idx ON audit_logs (entity, entity_id, created_at DESC);
CREATE INDEX audit_logs_branch_idx ON audit_logs (branch_id, created_at DESC);
CREATE INDEX audit_logs_actor_idx ON audit_logs (actor, created_at DESC);

CREATE FUNCTION audit_logs_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'the audit log is append only' USING ERRCODE = 'integrity_constraint_violation';
END $$;
CREATE TRIGGER audit_logs_append_only_trg BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION audit_logs_append_only();

-- A client that retries after a timeout sends the same key and gets the stored answer. The same key with a
-- different body is refused.
CREATE TABLE idempotency_keys (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        uuid NOT NULL REFERENCES users (id),
  scope          text NOT NULL,                    -- create_service, create_payment, complete_job ...
  key            text NOT NULL CHECK (key ~ '^[A-Za-z0-9_-]{8,64}$'),
  request_hash   text NOT NULL,
  resource_type  text,
  resource_id    uuid,
  expires_at     timestamptz NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, scope, key)
);
CREATE INDEX idempotency_keys_expiry_idx ON idempotency_keys (expires_at);

CREATE TABLE outbox_events (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  type            text NOT NULL,
  aggregate_type  text NOT NULL,
  aggregate_id    text NOT NULL,
  payload         jsonb NOT NULL,
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'dead')),
  attempts        int NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  available_at    timestamptz NOT NULL DEFAULT now(),
  sent_at         timestamptz,
  last_error      text,
  created_at      timestamptz NOT NULL DEFAULT now()
);
-- The worker claims the oldest due rows (FOR UPDATE SKIP LOCKED); this index keeps that cheap as history grows.
CREATE INDEX outbox_pending_due_idx ON outbox_events (available_at) WHERE status = 'pending';

COMMIT;
