-- Event actions for the audit trail (spec 0007 child 0001): sign in and account security events, written through the
-- same in transaction call as create, update and delete. Values only, no table or column changes.
ALTER TYPE "AuditAction" ADD VALUE 'sign_in';
ALTER TYPE "AuditAction" ADD VALUE 'sign_out';
ALTER TYPE "AuditAction" ADD VALUE 'sign_out_all';
ALTER TYPE "AuditAction" ADD VALUE 'password_change';
ALTER TYPE "AuditAction" ADD VALUE 'password_reset';
ALTER TYPE "AuditAction" ADD VALUE 'email_verify';
ALTER TYPE "AuditAction" ADD VALUE 'account_lock';
ALTER TYPE "AuditAction" ADD VALUE 'user_status_change';
