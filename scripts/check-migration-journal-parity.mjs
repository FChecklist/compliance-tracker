#!/usr/bin/env node
// R81 -- every migration file must be REACHABLE, or be listed as debt.
//
// THE HOLE THIS CLOSES. This repository has TWO independent migration ledgers
// and they do not reconcile:
//
//   1. drizzle/meta/_journal.json  +  drizzle.__drizzle_migrations
//      Read by `bun db:migrate` (scripts/apply-migrations.mjs) and by the CI
//      replay harness (scripts/replay-migrations-from-empty.mjs). BOTH iterate
//      journal.entries. A .sql file with no journal entry is never applied and
//      never replayed.
//   2. supabase_migrations.schema_migrations
//      Written when DDL is applied through Supabase's own migration path.
//      Nothing in this repository reads it.
//
// So DDL applied through path 2 is LIVE and simultaneously INVISIBLE to every
// mechanism that builds a fresh database. On 2026-09-08 four migrations were in
// exactly that state. The replay harness reported green throughout, because a
// harness cannot miss a file it never looks at -- the same false-assurance
// shape as a passing test suite for a control with no call sites.
//
// check-migration-integrity.mjs deliberately does NOT check file<->journal
// parity; its own header says so and cites three known orphans (0294-0296) as
// the reason. That exception was sound when it was three. It had grown to
// sixteen before anything reported it, because nothing was counting.
//
// WHAT THIS CHECKS, and why the allowlist is the point rather than a loophole:
// a bare "no orphans" rule would fail on day one against files that are
// legitimately unjournaled, so it would be switched off within a week. Instead
// every orphan must be NAMED here with a category:
//
//   OPERATIONAL -- a one-off maintenance script that was never schema and must
//                  never replay (the R75 grant/revoke pairs temporarily lift a
//                  privilege and put it back; replaying half of that pair on a
//                  fresh database would grant and never revoke).
//   DEBT        -- real schema that IS missing from fresh databases. Each entry
//                  names its fault row. Emptying this category closes the fault.
//   PENDING     -- a proposed migration that is NOT APPLIED and must not be applied
//                  by any run until the owner approves it; journal it then.
//
// A NEW unlisted orphan fails the build. That is the regression this exists to
// stop: it is what would have caught all four of 2026-09-08's, on the commit
// that introduced them.
import fs from "node:fs"
import path from "node:path"

const DRIZZLE = path.resolve(import.meta.dirname, "..", "drizzle")

const ALLOWED = {
  // 0294/0295 closed 2026-09-10 (fault R81_F37): both are real schema
  // (CREATE TABLE + RLS, verified by reading the files), now journaled at
  // idx 394/395 in drizzle/meta/_journal.json. DEBT category emptied per
  // this file's own header ("closing R81_F37 means emptying that list, not
  // extending it") -- do not re-add them here; if they ever go missing from
  // the journal again that is a regression, not a return to a known state.
  "0562_r75_phase0_backup_grant_missing_sequence_select": { cat: "OPERATIONAL", note: "R75 Phase 0 one-off backup grant" },
  "0563_r75_phase0_backup_grant_remaining_sequence_select": { cat: "OPERATIONAL", note: "R75 Phase 0 one-off backup grant" },
  "0564_r75_phase0_backup_temp_bypassrls_grant": { cat: "OPERATIONAL", note: "temporary BYPASSRLS; paired with 0566 revoke -- must never replay" },
  "0565_r75_phase0_backup_grant_embedding_cache_select": { cat: "OPERATIONAL", note: "R75 Phase 0 one-off backup grant" },
  "0566_r75_phase0_backup_temp_bypassrls_revoke": { cat: "OPERATIONAL", note: "revoke half of the 0564 pair" },
  "0567_r75_phase0_backup_temp_bypassrls_grant_2": { cat: "OPERATIONAL", note: "temporary BYPASSRLS; paired with 0568 revoke -- must never replay" },
  "0568_r75_phase0_backup_temp_bypassrls_revoke_2": { cat: "OPERATIONAL", note: "revoke half of the 0567 pair" },
  // DPDP-021 (2026-12-24): proposed schema held out of the journal on purpose, so that nothing applies it.
  "0764_dpdp_invite_pending_approval": { cat: "PENDING", note: "DPDP port from veridian-dpdp, NOT APPLIED; must not be journaled until the owner approves applying it" },
  "0765_dpdp_consent_token_hash": { cat: "PENDING", note: "DPDP port from veridian-dpdp, NOT APPLIED; must not be journaled until the owner approves applying it" },
  "0766_dpdp_grievance_officer_designation": { cat: "PENDING", note: "DPDP port from veridian-dpdp, NOT APPLIED; must not be journaled until the owner approves applying it" },
  "0767_dpdp_monday_digest_0900_ist": { cat: "PENDING", note: "DPDP port from veridian-dpdp, NOT APPLIED; must not be journaled until the owner approves applying it" },
  "0768_dpdp_membership_app_runtime_no_write": { cat: "PENDING", note: "DPDP port from veridian-dpdp, NOT APPLIED; must not be journaled until the owner approves applying it" },
  "0769_dpdp_grievance_officer_target_30_days": { cat: "PENDING", note: "DPDP port from veridian-dpdp, NOT APPLIED; must not be journaled until the owner approves applying it" },
  "0770_dpdp_event_append_only": { cat: "PENDING", note: "DPDP port from veridian-dpdp, NOT APPLIED; must not be journaled until the owner approves applying it" },
  "0771_dpdp_events_without_email": { cat: "PENDING", note: "DPDP port from veridian-dpdp, NOT APPLIED; must not be journaled until the owner approves applying it" },
  "0772_dpdp_owner_invite_state": { cat: "PENDING", note: "DPDP port from veridian-dpdp, NOT APPLIED; must not be journaled until the owner approves applying it" },
  "0773_dpdp_contact_kind": { cat: "PENDING", note: "DPDP port from veridian-dpdp, NOT APPLIED; must not be journaled until the owner approves applying it" },
  "0774_dpdp_icp_starter_at_creation": { cat: "PENDING", note: "DPDP port from veridian-dpdp, NOT APPLIED; must not be journaled until the owner approves applying it" },
  "0775_dpdp_recipient_groups": { cat: "PENDING", note: "DPDP port from veridian-dpdp, NOT APPLIED; must not be journaled until the owner approves applying it" },
  "0776_dpdp_policy_text": { cat: "PENDING", note: "DPDP port from veridian-dpdp, NOT APPLIED; must not be journaled until the owner approves applying it" },
  "0777_dpdp_save_officer": { cat: "PENDING", note: "DPDP port from veridian-dpdp, NOT APPLIED; must not be journaled until the owner approves applying it" },
  "0778_dpdp_public_page": { cat: "PENDING", note: "DPDP port from veridian-dpdp, NOT APPLIED; must not be journaled until the owner approves applying it" },
  "0779_dpdp_icp_item_answer": { cat: "PENDING", note: "DPDP port from veridian-dpdp, NOT APPLIED; must not be journaled until the owner approves applying it" },
  "0780_dpdp_answer_link": { cat: "PENDING", note: "DPDP port from veridian-dpdp, NOT APPLIED; must not be journaled until the owner approves applying it" },
  "0781_dpdp_my_clients_pending_since": { cat: "PENDING", note: "DPDP port from veridian-dpdp, NOT APPLIED; must not be journaled until the owner approves applying it" },
  "0782_dpdp_decision_record": { cat: "PENDING", note: "DPDP port from veridian-dpdp, NOT APPLIED; must not be journaled until the owner approves applying it" },
  "0783_dpdp_decision_email": { cat: "PENDING", note: "DPDP port from veridian-dpdp, NOT APPLIED; must not be journaled until the owner approves applying it" },
  "0784_dpdp_own_history": { cat: "PENDING", note: "DPDP port from veridian-dpdp, NOT APPLIED; must not be journaled until the owner approves applying it" },
  "0785_dpdp_answer_undo": { cat: "PENDING", note: "DPDP port from veridian-dpdp, NOT APPLIED; must not be journaled until the owner approves applying it" },
  "0786_dpdp_email_log": { cat: "PENDING", note: "DPDP port from veridian-dpdp, NOT APPLIED; must not be journaled until the owner approves applying it" },
  "0787_dpdp_reply_14_days": { cat: "PENDING", note: "DPDP port from veridian-dpdp, NOT APPLIED; must not be journaled until the owner approves applying it" },
  "0790_dpdp_public_page_approval": { cat: "PENDING", note: "DPDP port from veridian-dpdp, NOT APPLIED; must not be journaled until the owner approves applying it" },
  "0793_dpdp_icp_starter_all_12": { cat: "PENDING", note: "DPDP port from veridian-dpdp, NOT APPLIED; must not be journaled until the owner approves applying it" },
  "0795_dpdp_officer_appointment_choice": { cat: "PENDING", note: "DPDP port from veridian-dpdp, NOT APPLIED; must not be journaled until the owner approves applying it" },
  "0797_dpdp_plain_wording": { cat: "PENDING", note: "DPDP port from veridian-dpdp, NOT APPLIED; must not be journaled until the owner approves applying it" },
}

const journal = JSON.parse(fs.readFileSync(path.join(DRIZZLE, "meta", "_journal.json"), "utf8"))
const tags = new Set(journal.entries.map((e) => e.tag))
const files = fs.readdirSync(DRIZZLE).filter((f) => f.endsWith(".sql")).map((f) => f.slice(0, -4)).sort()

const failures = []

// direction 1: a .sql file nobody will ever apply
const orphans = files.filter((f) => !tags.has(f))
for (const o of orphans) {
  if (!ALLOWED[o]) {
    failures.push(
      `${o}.sql has NO entry in drizzle/meta/_journal.json.\n` +
      `    Nothing applies it and nothing replays it -- it will be missing from every fresh database,\n` +
      `    silently, including CI's. If it was applied through Supabase's migration path, that ledger\n` +
      `    is not read here. Add a journal entry, or list it in ALLOWED with a category and a reason.`,
    )
  }
}

// direction 2: a journal entry whose file is gone -- the run would crash mid-transaction
const fileSet = new Set(files)
for (const e of journal.entries) {
  if (!fileSet.has(e.tag)) {
    failures.push(`journal entry "${e.tag}" has no drizzle/${e.tag}.sql. apply-migrations.mjs would throw on readFileSync mid-transaction.`)
  }
}

// direction 3: the allowlist must not rot either
for (const k of Object.keys(ALLOWED)) {
  if (!fileSet.has(k)) failures.push(`ALLOWED lists "${k}" but drizzle/${k}.sql does not exist. Remove the stale entry.`)
  else if (tags.has(k)) failures.push(`ALLOWED lists "${k}" but it IS journaled now. Remove the entry -- the exception is spent.`)
}

const debt = orphans.filter((o) => ALLOWED[o]?.cat === "DEBT")
const ops = orphans.filter((o) => ALLOWED[o]?.cat === "OPERATIONAL")
const pending = orphans.filter((o) => ALLOWED[o]?.cat === "PENDING")
console.log(`migration journal parity: ${files.length} .sql files, ${journal.entries.length} journal entries`)
console.log(`  unjournaled: ${orphans.length}  (${debt.length} DEBT, ${ops.length} OPERATIONAL, ${pending.length} PENDING, ${orphans.length - debt.length - ops.length - pending.length} UNLISTED)`)
if (debt.length) {
  console.log(`\n  DEBT -- real schema missing from fresh databases (fault R81_F37):`)
  for (const d of debt) console.log(`    ${d}`)
  console.log(`  Closing R81_F37 means emptying that list, not extending it.`)
}
for (const f of failures) console.error(`\nFAIL  ${f}`)
if (failures.length) {
  console.error(`\n${failures.length} failure(s). A migration the build cannot see is not applied, however green the replay is.`)
  process.exit(1)
}
process.exit(0)
