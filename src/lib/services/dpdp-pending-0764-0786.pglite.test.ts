/// <reference types="bun-types" />
// Project: CMPL (DPDP)   Change: DPDP-021..024   Date: 2026-12-24
// Offline proof on PGlite (a database inside the test process; no live database is touched) for the ported, NOT APPLIED migrations
// drizzle/0764 to 0797 (the numbers not in use are skipped) and their down files. The older migrations are replayed first, on a small stand-in for Supabase.
//   023: for every file, take a picture of the schema, apply the file, apply its down file, and compare the two pictures.
//        The picture is read from the system catalogs (PGlite has no pg_dump), so it is equivalent to, not the same as, a schema dump.
//   024: a firm signs up and creates a client, with all of 0764 to 0797 applied.
// Run: bun test --isolate src/lib/services/dpdp-pending-0764-0786.pglite.test.ts
import { beforeAll, describe, expect, test } from 'bun:test'
import { PGlite } from '@electric-sql/pglite'
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto'
import { read } from './dpdp-pglite-base'

const REFERENCE = [
  '0415_dpdp_phase1_schema',
  '0416_dpdp_fix_function_search_path',
  '0417_dpdp_phase2_auth_tables',
  '0418_dpdp_session_nullable_active_org',
  '0419_dpdp_organisation_insert_policy_fix',
  '0420_dpdp_bootstrap_rls_fixes',
  '0421_dpdp_organisation_preauth_select',
  '0422_dpdp_obligation_write_restrict_auditors',
  '0423_dpdp_commercial_and_panel_schema',
  '0424_dpdp_ai_link_and_proposals',
  '0425_dpdp_projection_function',
  '0426_dpdp_proof_modes_erasure_tasks',
  '0427_dpdp_membership_scoped_email',
  '0599_dpdp_grant_app_runtime_task_email_token',
  '0600_dpdp_fix_email_token_update_policy_org_scoped',
  '0601_dpdp_wo010_one_page_schema',
  '0602_dpdp_wo010_library_seed',
  '0603_dpdp_wo010_organisation_product',
  '0604_dpdp_wo011_step2_browser_rpc',
  '0605_dpdp_wo011_step3_owner_rpc',
  '0606_dpdp_wo011_step4_timer',
  '0607_dpdp_wo012_ai_link',
  '0608_dpdp_wo011_step4_bearer_check',
  '0609_dpdp_wo011_step5_rpc',
  '0610_dpdp_wo013_ai_work_link',
  '0611_dpdp_wo014_brand_share',
  '0612_dpdp_wo010_my_clients_stage_fix',
  '0654_dpdp_wo015_digest_indexes_self_signup',
  '0655_dpdp_wo016_refer_and_earn',
  '0656_dpdp_wo016_monday_billing_banner',
  '0657_dpdp_wo016_step2_invite_and_link_personalization',
  '0658_dpdp_payment_confirmation_flow',
  '0659_dpdp_invoice_details_for_timer',
  '0660_dpdp_invoice_email_kind',
  '0661_dpdp_my_billing_proof_fields',
  '0662_dpdp_single_mailbox_mail_log',
  '0663_dpdp_email_ai_work_link',
  '0664_dpdp_email_ai_link_hardening',
  '0665_dpdp_ai_link_jobs_template_key',
  '0666_dpdp_page_job_controls',
  '0667_dpdp_operator_daily_digest',
  '0671_dpdp_ai_suggestions',
  '0673_dpdp_razorpay_sales_lifecycle',
  '0674_dpdp_sales_partner_lifecycle',
  '0676_dpdp_claim_reject_and_ai_link_billing_notice',
  '0694_dpdp_ai_link_register',
  '0695_dpdp_ai_link_email_short_and_unfamiliar_use',
  '0720_dpdp_ai_link_hide_emails_default',
  '0721_dpdp_rls_on_for_every_dpdp_table',
  '0722_dpdp_payment_proof_storage_policy',
  '0723_dpdp_partner_payout_encrypted',
  '0724_dpdp_retention_sweep_and_offboarding',
  '0725_dpdp_consent_page_purposes_guardian_withdraw',
  '0726_dpdp_breach_rule7_fields',
  '0731_dpdp_audit_trail',
  '0733_dpdp_visitor_journey',
  '0734_dpdp_account_opening_plans_billing',
  '0735_dpdp_test_live_mode_profile_capture',
  '0747_dpdp_pay_order_product_variation',
  '0748_dpdp_terms_acceptance',
  '0749_dpdp_ledger_c',
  '0750_dpdp_ledger_tick_cadence',
  '0751_dpdp_audit_ai_read',
  '0752_dpdp_own_rights',
  '0755_dpdp_pricing_trial_pack_and_per_client',
  '0756_dpdp_extra_client_price_rs50',
  '0761_dpdp_icp_identify_classify',
  '0762_dpdp_icp_prove',
  '0763_dpdp_icp_monday_block',
]
const PENDING = [
  '0764_dpdp_invite_pending_approval',
  '0765_dpdp_consent_token_hash',
  '0766_dpdp_grievance_officer_designation',
  '0767_dpdp_monday_digest_0900_ist',
  '0768_dpdp_membership_app_runtime_no_write',
  '0769_dpdp_grievance_officer_target_30_days',
  '0770_dpdp_event_append_only',
  '0771_dpdp_events_without_email',
  '0772_dpdp_owner_invite_state',
  '0773_dpdp_contact_kind',
  '0774_dpdp_icp_starter_at_creation',
  '0775_dpdp_recipient_groups',
  '0776_dpdp_policy_text',
  '0777_dpdp_save_officer',
  '0778_dpdp_public_page',
  '0779_dpdp_icp_item_answer',
  '0780_dpdp_answer_link',
  '0781_dpdp_my_clients_pending_since',
  '0782_dpdp_decision_record',
  '0783_dpdp_decision_email',
  '0784_dpdp_own_history',
  '0785_dpdp_answer_undo',
  '0786_dpdp_email_log',
  '0787_dpdp_reply_14_days',
  '0790_dpdp_public_page_approval',
  '0793_dpdp_icp_starter_all_12',
  '0795_dpdp_officer_appointment_choice',
  '0797_dpdp_plain_wording',
]

// psql-only lines (\set ...) and the two extensions a stock database lacks are dropped before running a file.
const sqlOf = (path: string) => read(path).replace(/^\\.*$/gm, '').replace(/^.*create extension .*pg_(net|cron).*$/gim, '')
const up = (db: PGlite, name: string) => db.exec(sqlOf(`drizzle/${name}.sql`))
const down = (db: PGlite, name: string) => db.exec(sqlOf(`drizzle/down/${name}.down.sql`))

async function baseDatabase(): Promise<PGlite> {
  const db = new PGlite({ extensions: { pgcrypto } })
  await db.exec(read('src/lib/services/__fixtures__/dpdp-pending/supabase-stand-in.sql'))
  // some older files call a function before a later line defines it, so body checking is off for the replay only
  await db.exec('set check_function_bodies = off')
  for (const name of REFERENCE) {
    try {
      await up(db, name)
    } catch (e) {
      throw new Error(`${name}: ${(e as Error).message}`)
    }
  }
  await db.exec('set check_function_bodies = on; reset search_path')
  // 0654 only schedules the Monday retry job where pg_cron exists; 0767 moves it, so it is created here as 0654 would
  await db.exec(`select cron.schedule('dpdp-monday-retry', '30 1,3,6 * * 1', 'select 1')`)
  return db
}

// one line per object: functions (body and grants), tables, columns, constraints, indexes, triggers, types, policies, table and column grants, timer jobs
const SCHEMA_SQL = `
with ns as (select oid, nspname from pg_namespace where nspname in ('public', 'dpdp', 'auth', 'extensions', 'storage', 'vault'))
select line from (
  select 'function ' || p.oid::regprocedure::text || ' ' || pg_get_functiondef(p.oid) || ' acl=' || coalesce(p.proacl::text, 'default') as line
    from pg_proc p join ns on ns.oid = p.pronamespace
   where p.prokind in ('f', 'p') and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')
  union all select 'relation ' || ns.nspname || '.' || c.relname || ' ' || c.relkind::text || ' rls=' || c.relrowsecurity || c.relforcerowsecurity || ' acl=' || coalesce(c.relacl::text, 'default')
    || coalesce(' view=' || case when c.relkind in ('v', 'm') then pg_get_viewdef(c.oid) end, '') from pg_class c join ns on ns.oid = c.relnamespace where c.relkind in ('r', 'p', 'v', 'm', 'S')
  union all select 'column ' || ns.nspname || '.' || c.relname || '.' || a.attname || ' ' || format_type(a.atttypid, a.atttypmod) || ' notnull=' || a.attnotnull
    || ' default=' || coalesce(pg_get_expr(d.adbin, d.adrelid), '') || ' acl=' || coalesce(a.attacl::text, '')
    from pg_attribute a join pg_class c on c.oid = a.attrelid join ns on ns.oid = c.relnamespace left join pg_attrdef d on d.adrelid = c.oid and d.adnum = a.attnum
   where a.attnum > 0 and not a.attisdropped and c.relkind in ('r', 'p', 'v', 'm')
  union all select 'constraint ' || conrelid::regclass::text || ' ' || conname || ' ' || pg_get_constraintdef(oid) from pg_constraint where connamespace in (select oid from ns)
  union all select 'index ' || indexdef from pg_indexes where schemaname in (select nspname from ns)
  union all select 'trigger ' || pg_get_triggerdef(t.oid) || ' ' || t.tgenabled::text from pg_trigger t join pg_class c on c.oid = t.tgrelid join ns on ns.oid = c.relnamespace where not t.tgisinternal
  union all select 'type ' || ns.nspname || '.' || t.typname || ' ' || coalesce((select string_agg(e.enumlabel, ',' order by e.enumsortorder) from pg_enum e where e.enumtypid = t.oid), '')
    from pg_type t join ns on ns.oid = t.typnamespace where t.typtype in ('e', 'd')
  union all select 'policy ' || schemaname || '.' || tablename || ' ' || policyname || ' ' || cmd || ' ' || roles::text || ' ' || coalesce(qual, '') || ' ' || coalesce(with_check, '') from pg_policies
  union all select 'job ' || jobname || ' ' || schedule || ' ' || command from cron.job
) s order by line`
// comments inside function bodies are not schema: a down file may restore the same body without one of its comments
const bare = (line: string) => (line.startsWith('function ') ? line.replace(/--[^\n]*/g, '').replace(/\s*\n\s*/g, '\n') : line)
const picture = async (db: PGlite) => (await db.query<{ line: string }>(SCHEMA_SQL)).rows.map((r) => bare(r.line))

// What a down file leaves behind ON PURPOSE (each file says so in its header). Anything else left over fails the test.
const LEFT_BEHIND: Record<string, RegExp[]> = {
  // 0765 keeps the hash column, its two functions, index and trigger, and leaves the plain token column nullable (already emptied)
  '0765': [
    /^\+ column dpdp\.consent_token\.token_hash /,
    /^\+ function dpdp\.(consent_token_keep_hash_only\(\)|token_sha256\(text\)) /,
    /^\+ index CREATE UNIQUE INDEX consent_token_token_hash_unique /,
    /^\+ trigger CREATE TRIGGER consent_token_keep_hash_only /,
    /^[+-] column dpdp\.consent_token\.token text /,
    /^- constraint dpdp\.consent_token consent_token_token_not_null /,
  ],
}
// 0783's down file re-adds the narrower e-mail kind list as NOT VALID so recorded rows are kept; the list itself must still match
const ALLOW_NOT_VALID: Record<string, string> = { '0783': 'email_send_kind_check' }

describe('DPDP-023: each down file puts the schema back', () => {
  let db: PGlite
  beforeAll(async () => {
    db = await baseDatabase()
  }, 300_000)
  for (const name of PENDING) {
    test(name, async () => {
      const before = await picture(db)
      try {
        await up(db, name)
        await down(db, name)
      } catch (e) {
        await db.exec('rollback')
        throw e
      }
      const loose = ALLOW_NOT_VALID[name.slice(0, 4)]
      const after = (await picture(db)).map((l) => (loose && l.includes(loose) ? l.replace(/ NOT VALID$/, '') : l))
      const known = LEFT_BEHIND[name.slice(0, 4)] ?? []
      const unexpected = [...after.filter((l) => !before.includes(l)).map((l) => `+ ${l}`), ...before.filter((l) => !after.includes(l)).map((l) => `- ${l}`)].filter(
        (l) => !known.some((k) => k.test(l)),
      )
      await up(db, name) // leave it applied for the next file, which builds on it
      expect(unexpected).toEqual([])
    }, 120_000)
  }

  test('0765 is NOT reversible for data: the plain consent tokens it clears do not come back', async () => {
    expect(read('drizzle/down/0765_dpdp_consent_token_hash.down.sql')).toContain('cannot be restored')
    expect(read('drizzle/0765_dpdp_consent_token_hash.sql')).toContain('NOT APPLIED')
  })
})

describe('0787 rollback: reply dates saved before the change come back', () => {
  test('an open request is pulled in to 14 days and the down file restores its old date', async () => {
    const db = await baseDatabase()
    for (const name of PENDING.filter((n) => n < '0787')) await up(db, name)
    await db.exec(`insert into dpdp.identity (id, primary_email) values ('i-0787', 'person@example.test')`)
    await db.exec(`insert into dpdp.person_request (identity_id, kind, ticket_no, received_at, due_at) values ('i-0787', 'access', 'T-0787', '2026-12-01', '2026-12-31')`)
    const due = async () => (await db.query<{ d: string }>(`select to_char(due_at, 'YYYY-MM-DD') as d from dpdp.person_request where ticket_no = 'T-0787'`)).rows[0].d
    await up(db, '0787_dpdp_reply_14_days')
    expect(await due()).toBe('2026-12-15')
    await down(db, '0787_dpdp_reply_14_days')
    expect(await due()).toBe('2026-12-31')
  }, 300_000)
})

describe('DPDP-024: a firm signs up and creates a client, with 0764 to 0797 applied', () => {
  type J = Record<string, any>
  const FIRM_OWNER = 'partner@firm.test'
  const CLIENT_OWNER = 'principal@client.test'
  let db: PGlite
  let firm: J
  let client: J
  const one = async <T = J>(sql: string, params: unknown[] = []) => (await db.query<{ r: T }>(sql, params)).rows[0].r
  const rows = async (sql: string, params: unknown[] = []) => (await db.query<J>(sql, params)).rows
  beforeAll(async () => {
    db = await baseDatabase()
    for (const name of PENDING) await up(db, name)
    await db.query(`select set_config('request.jwt.claims', $1, false)`, [JSON.stringify({ email: FIRM_OWNER })])
    const version = await one<string>(`select dpdp.terms_current_version() as r`)
    firm = await one(`select public.dpdp_open_account('firm', 'Mehta and Co', 'ICAI', null, null, null, null, null, null, $1, true) as r`, [version])
    client = await one(`select public.dpdp_create_client_org('Sunrise School', 'institution', $1) as r`, [CLIENT_OWNER])
  }, 300_000)

  test('the firm has an account row with its professional body', async () => {
    const account = await rows(`select * from dpdp.account where org_id = $1`, [firm.orgId])
    expect(account).toHaveLength(1)
    expect(account[0].professional_body).toBe('ICAI')
  })

  test('the client has an organisation, an owner membership (pending until accepted) and an account_client row', async () => {
    expect(await rows(`select 1 from dpdp.organisation where id = $1`, [client.orgId])).toHaveLength(1)
    const owner = await rows(`select id, state::text as state from dpdp.membership where org_id = $1 and level = 'owner'`, [client.orgId])
    expect(owner).toEqual([{ id: client.ownerMembershipId, state: 'pending' }])
    const link = await rows(`select * from dpdp.account_client where client_org_id = $1`, [client.orgId])
    expect(link).toHaveLength(1)
    expect(link[0].firm_org_id).toBe(firm.orgId)
  })

  test('dpdp_my_clients lists the client', async () => {
    const list = await one<unknown>(`select to_jsonb(public.dpdp_my_clients()) as r`)
    expect(JSON.stringify(list)).toContain(client.orgId)
  })
})
