-- VERIDIAN Review Framework Wave B (control/CONTROLLER.yaml
-- REVIEW-FRAMEWORK-01, 2026-07-16): real gap confirmed by reading this
-- schema -- Wave 41's crm_leads/crm_opportunities (0031_wave41_crm.sql)
-- never had a persistent company-level "account" record or a people-level
-- "contact" record underneath them. Full-depth build per the Owner's
-- standing no-MVP directive, sized for a 100-employee/500-project firm:
-- crm_accounts (company) + crm_contacts (person at that account), a nullable
-- bridge from crm_leads/crm_opportunities into both, and reuse of the
-- existing crm_stage_history ledger for account status transitions
-- (entityType='account') rather than a fourth history table.
--
-- NOT applied live to Supabase by this session -- left for the supervising
-- session, same convention as every other schema-touching claim in
-- ai-os/boss/ACTIVE-CLAIMS.yaml (see e.g. 0213/0214's own notes).

-- Real pg enum backing crmAccountStatusEnum in schema.ts, matching this
-- schema's established complianceSchemaDB.enum(...) convention for status
-- fields (e.g. employment_status, erp_payroll_run_status).
DO $$ BEGIN
  CREATE TYPE compliance.crm_account_status AS ENUM ('prospect', 'active', 'inactive', 'churned');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS compliance.crm_accounts (
  id text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  org_id text NOT NULL REFERENCES compliance.organisations(id),
  name text NOT NULL,
  industry text,
  employee_count_range text,
  website text,
  phone text,
  address_line1 text,
  address_line2 text,
  city text,
  state text,
  postal_code text,
  country text,
  status compliance.crm_account_status NOT NULL DEFAULT 'prospect',
  owner_id text REFERENCES compliance.users(id),
  company_id text,
  client_id text,
  erp_customer_id text,
  parent_account_id text,
  merged_into_account_id text,
  next_action_date date,
  next_action_note text,
  notes text,
  created_by_id text NOT NULL REFERENCES compliance.users(id),
  created_at timestamp NOT NULL DEFAULT now(),
  updated_at timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS compliance.crm_contacts (
  id text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  org_id text NOT NULL REFERENCES compliance.organisations(id),
  account_id text NOT NULL REFERENCES compliance.crm_accounts(id),
  first_name text NOT NULL,
  last_name text,
  title text,
  email text,
  phone text,
  mobile_phone text,
  role text,
  is_primary boolean NOT NULL DEFAULT false,
  is_decision_maker boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'active',
  notes text,
  created_by_id text NOT NULL REFERENCES compliance.users(id),
  created_at timestamp NOT NULL DEFAULT now(),
  updated_at timestamp NOT NULL DEFAULT now()
);

-- Nullable bridge from the existing crm_leads/crm_opportunities into the new
-- account/contact concept -- additive, every row created before this wave
-- is unaffected (both columns default NULL).
ALTER TABLE compliance.crm_leads ADD COLUMN IF NOT EXISTS account_id text;
ALTER TABLE compliance.crm_leads ADD COLUMN IF NOT EXISTS contact_id text;
ALTER TABLE compliance.crm_opportunities ADD COLUMN IF NOT EXISTS account_id text;
ALTER TABLE compliance.crm_opportunities ADD COLUMN IF NOT EXISTS contact_id text;

ALTER TABLE compliance.crm_accounts ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN
  CREATE POLICY app_runtime_org_scoped ON compliance.crm_accounts FOR ALL TO app_runtime
    USING (org_id = compliance.current_org_id());
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE POLICY service_role_bypass_crm_accounts ON compliance.crm_accounts FOR ALL TO service_role USING (true);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
GRANT SELECT, INSERT, UPDATE, DELETE ON compliance.crm_accounts TO app_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON compliance.crm_accounts TO service_role;

ALTER TABLE compliance.crm_contacts ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN
  CREATE POLICY app_runtime_org_scoped ON compliance.crm_contacts FOR ALL TO app_runtime
    USING (org_id = compliance.current_org_id());
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE POLICY service_role_bypass_crm_contacts ON compliance.crm_contacts FOR ALL TO service_role USING (true);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
GRANT SELECT, INSERT, UPDATE, DELETE ON compliance.crm_contacts TO app_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON compliance.crm_contacts TO service_role;

CREATE INDEX IF NOT EXISTS idx_crm_accounts_org_id ON compliance.crm_accounts(org_id);
CREATE INDEX IF NOT EXISTS idx_crm_accounts_status ON compliance.crm_accounts(status);
CREATE INDEX IF NOT EXISTS idx_crm_accounts_owner_id ON compliance.crm_accounts(owner_id);
CREATE INDEX IF NOT EXISTS idx_crm_accounts_parent_account_id ON compliance.crm_accounts(parent_account_id);
CREATE INDEX IF NOT EXISTS idx_crm_contacts_org_id ON compliance.crm_contacts(org_id);
CREATE INDEX IF NOT EXISTS idx_crm_contacts_account_id ON compliance.crm_contacts(account_id);
CREATE INDEX IF NOT EXISTS idx_crm_leads_account_id ON compliance.crm_leads(account_id);
CREATE INDEX IF NOT EXISTS idx_crm_opportunities_account_id ON compliance.crm_opportunities(account_id);

INSERT INTO compliance.module_registry (module_key, display_name, table_name, domain, category, is_core, description) VALUES
  ('crm_accounts', 'CRM Accounts', 'crm_accounts', 'crm', 'TOOLS', true, 'Company-level CRM record -- industry/size/address/lifecycle stage, with merge/dedup and an owning rep'),
  ('crm_contacts', 'CRM Contacts', 'crm_contacts', 'crm', 'TOOLS', true, 'People belonging to a CRM account -- title/role/decision-maker flag, linked to leads and opportunities')
ON CONFLICT (module_key) DO NOTHING;
