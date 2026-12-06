-- Proof that the schema refuses the mistakes the assignment worries about.
-- Run after schema-full-design.sql, on the same empty database:
--   psql -v ON_ERROR_STOP=1 -f schema-checks.sql
-- Every line prints "ok ..." or the script stops with an error. Everything runs in one transaction that is rolled back.

BEGIN;

CREATE FUNCTION pg_temp.must_fail(label text, stmt text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    EXECUTE stmt;
  EXCEPTION WHEN OTHERS THEN
    RAISE NOTICE 'ok  refused: % (%)', label, SQLERRM;
    RETURN;
  END;
  RAISE EXCEPTION 'NOT REFUSED: %', label;
END $$;

CREATE FUNCTION pg_temp.must_pass(label text, stmt text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE stmt;
  RAISE NOTICE 'ok  allowed: %', label;
END $$;

-- Fixtures: two branches, a customer in branch A with two addresses, one engineer, one office user, one approver.
INSERT INTO roles (id, name) VALUES ('00000000-0000-0000-0000-0000000000a1', 'office');
INSERT INTO branches (id, code, name) VALUES
  ('00000000-0000-0000-0000-00000000000a', 'BR_A', 'Branch A'),
  ('00000000-0000-0000-0000-00000000000b', 'BR_B', 'Branch B');
INSERT INTO users (id, email, password_hash, name, role_id) VALUES
  ('00000000-0000-0000-0000-0000000000e1', 'eng@x.test', 'h', 'Engineer', '00000000-0000-0000-0000-0000000000a1'),
  ('00000000-0000-0000-0000-0000000000e2', 'office@x.test', 'h', 'Office', '00000000-0000-0000-0000-0000000000a1'),
  ('00000000-0000-0000-0000-0000000000e3', 'boss@x.test', 'h', 'Approver', '00000000-0000-0000-0000-0000000000a1');
INSERT INTO customers (id, branch_id, name) VALUES
  ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-00000000000a', 'Asha'),
  ('00000000-0000-0000-0000-0000000000c2', '00000000-0000-0000-0000-00000000000b', 'Ben');
INSERT INTO service_addresses (id, customer_id, label, line1, city, postal_code) VALUES
  ('00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000c1', 'Home', '1 Road', 'Pune', '411001'),
  ('00000000-0000-0000-0000-0000000000d2', '00000000-0000-0000-0000-0000000000c1', 'Shop', '2 Road', 'Pune', '411002'),
  ('00000000-0000-0000-0000-0000000000d3', '00000000-0000-0000-0000-0000000000c2', 'Home', '3 Road', 'Mumbai', '400001');
INSERT INTO plans (id, code, name) VALUES ('00000000-0000-0000-0000-0000000000b1', 'FIBER_100', 'Fiber 100');
INSERT INTO plan_versions (id, plan_id, version, price_minor, currency, billing_period, benefits) VALUES
  ('00000000-0000-0000-0000-0000000000f1', '00000000-0000-0000-0000-0000000000b1', 1, 79900, 'INR', 'monthly', '{"mbps":100}');

-- 1. A customer can have several services at several addresses, and each is independent.
SELECT pg_temp.must_pass('two services for one customer at two addresses', $q$
  INSERT INTO services (id, customer_id, branch_id, address_id, plan_version_id, created_by) VALUES
   ('00000000-0000-0000-0000-000000000501', '00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000f1', '00000000-0000-0000-0000-0000000000e2'),
   ('00000000-0000-0000-0000-000000000502', '00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-0000-0000000000d2', '00000000-0000-0000-0000-0000000000f1', '00000000-0000-0000-0000-0000000000e2')$q$);
SELECT pg_temp.must_pass('moving service 1 to another address leaves service 2 alone', $q$
  UPDATE services SET address_id = '00000000-0000-0000-0000-0000000000d2', version = version + 1
  WHERE id = '00000000-0000-0000-0000-000000000501' AND (SELECT address_id FROM services WHERE id = '00000000-0000-0000-0000-000000000502') = '00000000-0000-0000-0000-0000000000d2'$q$);
SELECT pg_temp.must_fail('a service on another customer''s address', $q$
  INSERT INTO services (customer_id, branch_id, address_id, plan_version_id, created_by) VALUES
   ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-0000-0000000000d3', '00000000-0000-0000-0000-0000000000f1', '00000000-0000-0000-0000-0000000000e2')$q$);

-- 2. Branch pinning: a service cannot claim a branch different from its customer's.
SELECT pg_temp.must_fail('a service in branch B for a branch A customer', $q$
  INSERT INTO services (customer_id, branch_id, address_id, plan_version_id, created_by) VALUES
   ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-00000000000b',
    '00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000f1', '00000000-0000-0000-0000-0000000000e2')$q$);

-- 3. Price terms: plan versions are frozen, sold terms are never rewritten.
SELECT pg_temp.must_fail('changing the price of a published plan version', $q$
  UPDATE plan_versions SET price_minor = 99900 WHERE id = '00000000-0000-0000-0000-0000000000f1'$q$);
SELECT pg_temp.must_pass('closing a plan version with valid_to is allowed', $q$
  UPDATE plan_versions SET valid_to = now() + interval '1 day' WHERE id = '00000000-0000-0000-0000-0000000000f1'$q$);
SELECT pg_temp.must_pass('record the terms a service was sold with', $q$
  INSERT INTO service_terms (service_id, plan_version_id, price_minor, currency, billing_period, benefits)
  SELECT s.id, p.id, p.price_minor, p.currency, p.billing_period, p.benefits
  FROM services s JOIN plan_versions p ON p.id = s.plan_version_id WHERE s.id = '00000000-0000-0000-0000-000000000501'$q$);
SELECT pg_temp.must_fail('rewriting sold terms', $q$
  UPDATE service_terms SET price_minor = 1 WHERE service_id = '00000000-0000-0000-0000-000000000501'$q$);
SELECT pg_temp.must_fail('a terms change approved by the person who asked for it', $q$
  INSERT INTO service_terms_changes (service_id, effective_from, price_minor, reason, requested_by, approved_by)
  VALUES ('00000000-0000-0000-0000-000000000501', now(), 59900, 'loyalty discount agreed',
          '00000000-0000-0000-0000-0000000000e2', '00000000-0000-0000-0000-0000000000e2')$q$);
SELECT pg_temp.must_pass('an approved terms change, effective later', $q$
  INSERT INTO service_terms_changes (service_id, effective_from, price_minor, reason, requested_by, approved_by)
  VALUES ('00000000-0000-0000-0000-000000000501', now() + interval '30 days', 59900, 'loyalty discount agreed',
          '00000000-0000-0000-0000-0000000000e2', '00000000-0000-0000-0000-0000000000e3')$q$);
DO $$ BEGIN
  IF (SELECT price_minor FROM current_service_terms WHERE service_id = '00000000-0000-0000-0000-000000000501') <> 79900 THEN
    RAISE EXCEPTION 'the future change must not apply yet';
  END IF;
  RAISE NOTICE 'ok  the service still pays the sold price until the change takes effect';
END $$;

-- 4. Activation needs installation and payment, or an approved override.
SELECT pg_temp.must_fail('activating with no checks', $q$
  UPDATE services SET status = 'active', activated_at = now() WHERE id = '00000000-0000-0000-0000-000000000501'$q$);
SELECT pg_temp.must_fail('activating with installation only', $q$
  UPDATE services SET status = 'active', activated_at = now(), installation_verified_at = now()
  WHERE id = '00000000-0000-0000-0000-000000000501'$q$);
SELECT pg_temp.must_fail('an override approved by the requester', $q$
  INSERT INTO activation_overrides (service_id, waives, reason, requested_by, approved_by)
  VALUES ('00000000-0000-0000-0000-000000000501', ARRAY['payment'], 'customer is a partner site',
          '00000000-0000-0000-0000-0000000000e2', '00000000-0000-0000-0000-0000000000e2')$q$);
SELECT pg_temp.must_pass('activating with both checks', $q$
  UPDATE services SET status = 'active', activated_at = now(), installation_verified_at = now(), payment_verified_at = now()
  WHERE id = '00000000-0000-0000-0000-000000000501'$q$);
SELECT pg_temp.must_pass('activating through an approved override (two different people)', $q$
  WITH o AS (
    INSERT INTO activation_overrides (service_id, waives, reason, requested_by, approved_by)
    VALUES ('00000000-0000-0000-0000-000000000502', ARRAY['payment'], 'customer is a partner site',
            '00000000-0000-0000-0000-0000000000e2', '00000000-0000-0000-0000-0000000000e3')
    RETURNING id)
  UPDATE services SET status = 'active', activated_at = now(), installation_verified_at = now(), override_id = (SELECT id FROM o)
  WHERE id = '00000000-0000-0000-0000-000000000502'$q$);

-- 5. Installation jobs and offline sync.
INSERT INTO services (id, customer_id, branch_id, address_id, plan_version_id, created_by) VALUES
  ('00000000-0000-0000-0000-000000000503', '00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-00000000000a',
   '00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000f1', '00000000-0000-0000-0000-0000000000e2');
INSERT INTO installation_jobs (id, service_id, branch_id, engineer_id, status) VALUES
  ('00000000-0000-0000-0000-000000000601', '00000000-0000-0000-0000-000000000503', '00000000-0000-0000-0000-00000000000a',
   '00000000-0000-0000-0000-0000000000e1', 'assigned');
SELECT pg_temp.must_fail('a second job in flight for the same service', $q$
  INSERT INTO installation_jobs (service_id, branch_id, status) VALUES
   ('00000000-0000-0000-0000-000000000503', '00000000-0000-0000-0000-00000000000a', 'pending')$q$);
SELECT pg_temp.must_fail('a job in branch B for a branch A service', $q$
  INSERT INTO installation_jobs (service_id, branch_id, status) VALUES
   ('00000000-0000-0000-0000-000000000501', '00000000-0000-0000-0000-00000000000b', 'pending')$q$);
SELECT pg_temp.must_fail('an assigned job with no engineer', $q$
  INSERT INTO installation_jobs (service_id, branch_id, status) VALUES
   ('00000000-0000-0000-0000-000000000502', '00000000-0000-0000-0000-00000000000a', 'assigned')$q$);
SELECT pg_temp.must_pass('first submission from the device', $q$
  INSERT INTO job_submissions (job_id, client_submission_id, engineer_id, base_version, completed_on_device_at, outcome)
  VALUES ('00000000-0000-0000-0000-000000000601', '11111111-1111-1111-1111-111111111111',
          '00000000-0000-0000-0000-0000000000e1', 1, now(), 'accepted')$q$);
SELECT pg_temp.must_fail('the same submission uploaded again', $q$
  INSERT INTO job_submissions (job_id, client_submission_id, engineer_id, base_version, completed_on_device_at, outcome)
  VALUES ('00000000-0000-0000-0000-000000000601', '11111111-1111-1111-1111-111111111111',
          '00000000-0000-0000-0000-0000000000e1', 1, now(), 'accepted')$q$);
SELECT pg_temp.must_fail('a second accepted submission for the same job', $q$
  INSERT INTO job_submissions (job_id, client_submission_id, engineer_id, base_version, completed_on_device_at, outcome)
  VALUES ('00000000-0000-0000-0000-000000000601', '22222222-2222-2222-2222-222222222222',
          '00000000-0000-0000-0000-0000000000e1', 1, now(), 'accepted')$q$);
SELECT pg_temp.must_pass('a late submission is kept for review, not lost', $q$
  INSERT INTO job_submissions (job_id, client_submission_id, engineer_id, base_version, completed_on_device_at, outcome, conflict_reason)
  VALUES ('00000000-0000-0000-0000-000000000601', '33333333-3333-3333-3333-333333333333',
          '00000000-0000-0000-0000-0000000000e1', 1, now(), 'needs_review', 'job was cancelled while offline')$q$);
SELECT pg_temp.must_fail('a held submission with no reason', $q$
  INSERT INTO job_submissions (job_id, client_submission_id, engineer_id, base_version, completed_on_device_at, outcome)
  VALUES ('00000000-0000-0000-0000-000000000601', '44444444-4444-4444-4444-444444444444',
          '00000000-0000-0000-0000-0000000000e1', 1, now(), 'needs_review')$q$);
SELECT pg_temp.must_pass('record a device', $q$
  INSERT INTO job_materials (submission_id, kind, sku, serial_number)
  SELECT id, 'device', 'ONT-1', 'SN-0001' FROM job_submissions WHERE client_submission_id = '11111111-1111-1111-1111-111111111111'$q$);
SELECT pg_temp.must_fail('the same device serial recorded twice', $q$
  INSERT INTO job_materials (submission_id, kind, sku, serial_number)
  SELECT id, 'device', 'ONT-1', 'SN-0001' FROM job_submissions WHERE client_submission_id = '33333333-3333-3333-3333-333333333333'$q$);
SELECT pg_temp.must_fail('evidence larger than 10 MB', $q$
  INSERT INTO job_evidence (submission_id, kind, storage_key, sha256, content_type, size_bytes, captured_at)
  SELECT id, 'photo', 'k1', repeat('a', 64), 'image/jpeg', 99999999, now() FROM job_submissions
  WHERE client_submission_id = '11111111-1111-1111-1111-111111111111'$q$);

-- 6. Payments: duplicate callbacks, one live payment, no over allocation.
INSERT INTO invoices (id, number, customer_id, branch_id, service_id, currency, total_minor) VALUES
  ('00000000-0000-0000-0000-000000000701', 'INV-1', '00000000-0000-0000-0000-0000000000c1',
   '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-000000000503', 'INR', 79900);
SELECT pg_temp.must_fail('an invoice for a customer in another branch', $q$
  INSERT INTO invoices (number, customer_id, branch_id, currency, total_minor) VALUES
   ('INV-X', '00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-00000000000b', 'INR', 100)$q$);
INSERT INTO payments (id, invoice_id, customer_id, currency, amount_minor) VALUES
  ('00000000-0000-0000-0000-000000000801', '00000000-0000-0000-0000-000000000701',
   '00000000-0000-0000-0000-0000000000c1', 'INR', 79900);
SELECT pg_temp.must_fail('a second pending payment for the same invoice', $q$
  INSERT INTO payments (invoice_id, customer_id, currency, amount_minor) VALUES
   ('00000000-0000-0000-0000-000000000701', '00000000-0000-0000-0000-0000000000c1', 'INR', 79900)$q$);
SELECT pg_temp.must_pass('first delivery of a callback', $q$
  INSERT INTO payment_events (payment_id, gateway, provider_event_id, kind, outcome)
  VALUES ('00000000-0000-0000-0000-000000000801', 'stripe', 'evt_1', 'payment_succeeded', 'applied')$q$);
SELECT pg_temp.must_fail('the same callback delivered again', $q$
  INSERT INTO payment_events (payment_id, gateway, provider_event_id, kind, outcome)
  VALUES ('00000000-0000-0000-0000-000000000801', 'stripe', 'evt_1', 'payment_succeeded', 'applied')$q$);
SELECT pg_temp.must_pass('allocate the collected money to the invoice', $q$
  WITH a AS (INSERT INTO allocations (payment_id, invoice_id, amount_minor)
             VALUES ('00000000-0000-0000-0000-000000000801', '00000000-0000-0000-0000-000000000701', 79900) RETURNING 1),
       p AS (UPDATE payments SET status = 'paid', collected_minor = 79900, allocated_minor = 79900
             WHERE id = '00000000-0000-0000-0000-000000000801' RETURNING 1)
  UPDATE invoices SET allocated_minor = 79900, status = 'paid' WHERE id = '00000000-0000-0000-0000-000000000701'$q$);
SELECT pg_temp.must_fail('allocating the same payment to the same invoice twice', $q$
  INSERT INTO allocations (payment_id, invoice_id, amount_minor)
  VALUES ('00000000-0000-0000-0000-000000000801', '00000000-0000-0000-0000-000000000701', 1)$q$);
SELECT pg_temp.must_fail('allocating more than the invoice total', $q$
  UPDATE invoices SET allocated_minor = 79901 WHERE id = '00000000-0000-0000-0000-000000000701'$q$);
SELECT pg_temp.must_fail('allocating more than was collected', $q$
  UPDATE payments SET allocated_minor = 79901 WHERE id = '00000000-0000-0000-0000-000000000801'$q$);
SELECT pg_temp.must_fail('marking an invoice paid without full allocation', $q$
  INSERT INTO invoices (number, customer_id, branch_id, currency, total_minor, status, allocated_minor) VALUES
   ('INV-2', '00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-00000000000a', 'INR', 500, 'paid', 100)$q$);

-- 7. Client retries and the audit trail.
SELECT pg_temp.must_pass('store an idempotency key', $q$
  INSERT INTO idempotency_keys (user_id, scope, key, request_hash, expires_at)
  VALUES ('00000000-0000-0000-0000-0000000000e2', 'create_service', 'key-12345678', 'hash-a', now() + interval '1 day')$q$);
SELECT pg_temp.must_fail('the same user reusing the same key row', $q$
  INSERT INTO idempotency_keys (user_id, scope, key, request_hash, expires_at)
  VALUES ('00000000-0000-0000-0000-0000000000e2', 'create_service', 'key-12345678', 'hash-b', now() + interval '1 day')$q$);
SELECT pg_temp.must_pass('write an audit row', $q$
  INSERT INTO audit_logs (actor, action, entity, entity_id) VALUES ('user:e2', 'UPDATE', 'service', '501')$q$);
SELECT pg_temp.must_fail('editing an audit row', $q$UPDATE audit_logs SET action = 'x'$q$);
SELECT pg_temp.must_fail('deleting an audit row', $q$DELETE FROM audit_logs$q$);

ROLLBACK;
