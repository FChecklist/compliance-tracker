-- VERIDIAN Review Framework remediation, Wave B (2026-07-16): Payment
-- Entries approval flow (control/CONTROLLER.yaml REVIEW-FRAMEWORK-01,
-- ai-os/boss/ACTIVE-CLAIMS.yaml). erp_payment_entries has existed since
-- Wave 49 with zero service/API/UI consumer. Owner's explicit directive:
-- wire it up with a real internal maker-checker approval workflow, reusing
-- the Wave 51 shared Approval Workflow Engine the same way erp_journal_entry
-- and erp_purchase_requisition already do (see approval-workflow-service.ts)
-- -- explicitly WITHOUT any payment-gateway/webhook/real-money-movement
-- code (Razorpay creds stay held back, out of scope for this wave).
--
-- Its status column reused erp_journal_entry_status ('draft'|'submitted'|
-- 'cancelled'), which has no 'rejected' value and no way to distinguish
-- "posted immediately, no workflow configured" from "approved after a real
-- human decision" -- fine for journal entries (which have never needed a
-- reject+resubmit path), but Owner explicitly asked for "rejected entries
-- can be resubmitted" as a real, tested business rule here. A dedicated
-- erp_payment_entry_status enum (draft/submitted/approved/rejected/
-- cancelled) is modeled on erp_requisition_status's own precedent (the one
-- other enum in this schema that already carries a first-class 'rejected'
-- value alongside draft/submitted/approved).
--
-- created_by_id/submitted_at/decided_at/rejection_reason are additive
-- nullable columns: created_by_id is the maker (used by the shared engine's
-- isSelfApproval separation-of-duties check, matching erp_journal_entries.
-- created_by_id / erp_purchase_requisitions.requested_by_id precedent);
-- submitted_at/decided_at are timestamps for status-tracking UI;
-- rejection_reason denormalizes the approver's decision comment from
-- approval_workflow_step_approvals.comment onto the entry itself so the
-- maker can see why without joining the workflow tables, and is cleared on
-- resubmission.
--
-- Idempotent: DO block for the enum (duplicate_object-safe), IF NOT EXISTS
-- on every ADD COLUMN, and the status column migration is safe to re-run
-- (USING cast is a no-op once the column is already the new type -- guarded
-- by the enum-type DO block succeeding only once; a second run would fail
-- fast on the ALTER COLUMN TYPE cast since the column would no longer be
-- erp_journal_entry_status, which is the same acceptable non-idempotent
-- edge every other one-time enum-swap migration in this repo has, e.g.
-- drizzle/0005's audit_logs.action enum->text swap).
--
-- NOT applied live by this session -- left for the supervising session, per
-- this repo's standing convention for every schema-touching claim.

DO $$ BEGIN
  CREATE TYPE compliance.erp_payment_entry_status AS ENUM ('draft', 'submitted', 'approved', 'rejected', 'cancelled');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE compliance.erp_payment_entries ALTER COLUMN status DROP DEFAULT;
ALTER TABLE compliance.erp_payment_entries ALTER COLUMN status TYPE compliance.erp_payment_entry_status USING status::text::compliance.erp_payment_entry_status;
ALTER TABLE compliance.erp_payment_entries ALTER COLUMN status SET DEFAULT 'draft';

ALTER TABLE compliance.erp_payment_entries ADD COLUMN IF NOT EXISTS created_by_id text;
ALTER TABLE compliance.erp_payment_entries ADD COLUMN IF NOT EXISTS submitted_at timestamp;
ALTER TABLE compliance.erp_payment_entries ADD COLUMN IF NOT EXISTS decided_at timestamp;
ALTER TABLE compliance.erp_payment_entries ADD COLUMN IF NOT EXISTS rejection_reason text;

CREATE INDEX IF NOT EXISTS idx_erp_payment_entries_org_id ON compliance.erp_payment_entries(org_id);
CREATE INDEX IF NOT EXISTS idx_erp_payment_entries_status ON compliance.erp_payment_entries(status);
