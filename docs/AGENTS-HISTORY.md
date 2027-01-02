# AGENTS.md history: rationale for Operating Rules 6, 9-13

Moved verbatim from `AGENTS.md` on 2026-12-10, to keep the always-loaded instruction file short. The operative sentence of each rule stays in `AGENTS.md`. This file keeps the full incident history and reasoning. Nothing here overrides `AGENTS.md`.

## Rule 6 (original)

6. **Added 2026-07-10 (Boss directive, after two concurrent full-access agents collided on `main` — one agent's uncommitted work got silently swept into the other's unrelated commit): `main` now has GitHub branch protection requiring every change to go through a pull request that passes CI (Lint/Type Check/Build/Unit Tests) before it can merge. Direct pushes to `main`, including from a full-access agent's own PAT, will be rejected (`enforce_admins` is on — there is no bypass). No human approval is required on the PR itself (there's no dedicated reviewer to bottleneck on), so this doesn't slow down single-agent work — it only prevents two agents from silently overwriting each other's in-flight changes. Work on a branch, open a PR, let CI run, merge once green.

## Rules 9, 10, 11 (original)

9. **Added 2026-07-11 (Boss directive, `VERIDIAN_TASK_GOVERNANCE_CONSTITUTION.md`):** No agent may remove, weaken, disable, or route around any guardrail named in `scripts/check-guardrail-presence.mjs`'s manifest (task-tightening validation, the Policy Enforcement Engine, high-impact-action confirmation, floor-tier escalation, multi-tenant RLS context, and any guardrail added to that manifest after this date) without Rajat Agarwal's explicit written instruction, quoted in the PR description, and a corresponding update to the manifest itself explaining why. CI's "Guardrail Presence Check" job enforces the mechanical half of this (fails the build the moment a named marker disappears — see that script's own header for the honest limitation: this is a reviewable-diff guarantee via PR/CI, the same class every other rule in this file relies on, not a runtime-unbypassable lock). Every task, regardless of which agent or system creates it, is subject to the guardrails currently wired per `VERIDIAN_TASK_GOVERNANCE_CONSTITUTION.md` — extending guardrail coverage to a currently-unwired call site is always permitted and encouraged; narrowing it requires the sign-off above.

10. **Added 2026-07-11 (Boss directive, gap-analysis callout: "we wanted... peer review and also audit" — Rule 7(c) had been a written norm with zero CI enforcement until this rule):** Every AI Dev Team dispatch is classified into a complexity tier (`mechanical`/`integrative`/`judgment`, `src/lib/model-tier-eligibility.ts`) at dispatch time; a model that hasn't earned judgment-tier trust (currently: every model except `z-ai/glm-5.2` — `openai/gpt-5.5` was removed from the judgment tier 2026-07-14 per Owner directive, see `ai-os/CONSTITUTION.yaml`'s `ai_orchestra_tiers.levels[TIER-3]`) may **only** receive `mechanical`- or `integrative`-tier work, enforced at all three real dispatch surfaces (`/api/ai/team/dispatch`, `dispatch-repo.ts`, `ai-workforce-agent.mjs`), not just documented as a preference. Any PR from such a role's dispatch branch (`ai-team/<role>/*`) is **blocked from merging by CI** (`.github/workflows/mandatory-audit-check.yml`) until a comment starting with `AUDIT: PASS` or `AUDIT: FAIL` is posted — this is Rule 7(c) made a real merge gate instead of a habit. Honest limitation, not oversold: the check verifies an audit verdict was *asserted*, not that it was rigorous — the same class of guarantee as Rule 9's guardrail-presence check.

11. **Added 2026-07-14 (Boss directive, after the Owner confirmed 4 parallel Claude sessions were active across this codebase at once, with no way for one to see another's in-flight work):** Before selecting any gap/task to work on, every session must read `ai-os/boss/ACTIVE-CLAIMS.yaml` and register its own claim there per that file's own protocol, before starting real work. This does not replace Rule 6's PR/CI gate (which still prevents actual data loss) — it exists to prevent the different problem of two sessions independently spending a full work cycle building the same gap at once. Honest limitation, same class as Rule 10's: this is a cooperative registry enforced by each session's own discipline, not a technical lock — nothing stops a session from skipping it, the same way nothing cryptographically stops a skipped audit comment.

## Rule 12 (original)

12. **Added 2026-08-14 (Owner-approved, addendum to P1 UMR-20260806-171945-5767; citation:
    `/opt/veridian/ai-os/OWNER_DECISIONS_NEEDED_2026-07-23.yaml` entry
    `id=crontab-drift-approved-2026-08-14`, `status=approved`):** Real indexes already exist
    (on the host filesystem, outside this repo's own tree — not paths inside
    `compliance-tracker`) and are already used by the deterministic dedup reviewer for
    dispatch-level decisions — `system_index`, `capability_registry`, `wiring_registry` (all
    three: `/opt/veridian/ai-os/memory/superboss-register.sqlite`),
    `/opt/veridian/ai-os/memory/CLAUDE_MEMORY_INDEX.md`,
    `/opt/veridian/ai-os/memory/dead_ends.json`,
    `/opt/veridian/ai-os/memory/open_questions.json`. A cross-repo audit on 2026-08-14 found
    zero instances of any "check the index first" instruction in any real `AGENTS.md`, so
    different worker tasks were repeatedly re-discovering the same real facts via fresh
    exploratory search, wasting real tokens. Every worker must: (a) before broad exploratory
    search, check whether the fact needed is already answered by one of the six indexes
    above, and cite what was checked in the PR description or progress log, even if the check
    came up empty; (b) only do fresh search for what those indexes don't already answer —
    this is not a reason to skip real verification of current state, only a reason not to
    duplicate a search someone already did; (c) if a fresh search turns up a genuinely new
    fact worth reuse, write it back to the appropriate index (`capability_registry`/
    `wiring_registry` via `superboss-register.py`,
    `/opt/veridian/ai-os/memory/CLAUDE_MEMORY_INDEX.md`,
    `/opt/veridian/ai-os/memory/dead_ends.json`,
    `/opt/veridian/ai-os/memory/open_questions.json`) so the next worker doesn't have to
    rediscover it; (d) this does not relax any rule above — a cited index lookup is never a
    substitute for the audit, test, or completion requirements this file otherwise imposes.
    Does not assume zoekt or any other code-search service is running — no zoekt systemd
    unit exists as of this
    writing; verify what's actually available before relying on it.

## Rule 13 (original)

13. **Added 2026-08-16 (task-20260816-142705-find-and-eliminate-whatever-keeps-reassi,
    UMR-20260816-142651-d552, root-causing the recurring `projexa-ai.com`/`www` Vercel
    domain misassignment found 2026-07-27 and again 2026-08-16):** No agent may add,
    remove, or reassign a custom production domain between Vercel projects — via
    dashboard, REST API, or CLI, for any reason — without first reading
    `ai-os/DOMAIN_OWNERSHIP.yaml` and following its rules. Root cause of the two
    recurrences (full cited history in that file): every prior reassignment was a
    manual, unattended-by-code live Vercel action taken by a different session with
    no persisted canonical record to check first and no automated way for the next
    session to know a prior "fix" had already happened or been reversed — a
    governance/observability gap, not a code bug (confirmed by an exhaustive,
    negative-result search of every script/workflow on the box, cited in that file).
    `.github/workflows/domain-drift-check.yml` (installed and live as of 2026-08-30)
    polls the real Vercel API every 15 minutes and fails the run the moment live
    state stops matching that file's canonical record — this cannot technically
    block a manual dashboard/API change (nothing in this repo can), but it turns a
    recurrence that previously went unnoticed for days-to-weeks into one caught
    within ~15 minutes. Never use `vercel domains rm`/its REST equivalent (removes
    team ownership, not just a project-scoped detach) — see
    `ai-os/DOMAIN_OWNERSHIP.yaml` rule 4.

