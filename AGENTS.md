# AGENTS.md — Authorized AI Agents

> All agents listed here have been explicitly authorized by the repository owner.
> Owner: raajat.agarwal@gmail.com | ID: 9f3b0147-85ba-4461-9e27-aa782b313285

## Authorized Agents

### Super Boss (Claude Desktop, Sonnet 5.0, local machine) — added 2026-07-10
- **Authority**: takes orders from the repository owner only; may direct any other agent listed in this file (Z.ai GLM, Claude Code Secondary Agent) or in `src/lib/ai-team/roster.ts` (the AI Dev Team). No agent in this file outranks it.
- **Owner**: raajat.agarwal@gmail.com (user_id: 9f3b0147-85ba-4461-9e27-aa782b313285) — the only source of instructions this role acts on.
- **Trigger**: interactive Claude Code / Claude Desktop session, run directly from the owner's own machine — not a `repository_dispatch` event, and distinct from the headless "Claude Code (Secondary Agent)" `claude-task` path below (which has never had a working job behind it — see `Study_by_Claude.md`'s ANTHROPIC_API_KEY discussion, 2026-07-10).
- **Can**: everything the other agents can, plus orchestrate them directly — dispatch z.ai via `ai-team-workforce.yml`/local worktree runs, review/merge their PRs, drive CI, run live DB migrations via the Supabase MCP, make architecture calls that don't need to wait for a separate agent's turn.
- **Cannot**: push or merge directly to `main` (Rule 6 applies equally here — no agent is exempt from the PR/CI gate).

### Z.ai GLM (Primary Full-Stack Agent)
- **Authority**: FULL_ACCESS — all repositories, all files, all operations
- **Owner**: raajat.agarwal@gmail.com (user_id: 9f3b0147-85ba-4461-9e27-aa782b313285)
- **Trigger**: `repository_dispatch` event type `zai-task`
- **Can**: read/write all code, create branches, open PRs, deploy, run migrations, seed DB
- **Cannot**: push or merge directly to `main` (see Operating Rule 6, added 2026-07-10)
- **API key**: stored as `ZAI_API_KEY` in GitHub Secrets

### Claude Code (Secondary Agent)
- **Authority**: FULL_ACCESS — all repositories, all files, all operations
- **Owner**: raajat.agarwal@gmail.com
- **Trigger**: `repository_dispatch` event type `claude-task`
- **Can**: read/write all code, create branches, open PRs, architecture decisions, code review
- **Cannot**: push or merge directly to `main` (see Operating Rule 6, added 2026-07-10)
- **API key**: stored as `ANTHROPIC_API_KEY` in GitHub Secrets

## Operating Rules
1. Zero human coding — all changes made by AI agents only
2. All changes logged through SENTINEL (ai-os/sentinel/)
3. Open tasks/gaps are tracked in `ai-os/MASTER-TRACKER.yaml`; closed work is logged in `ai-os/boss/COMPLETED.yaml`. `ai-os/boss/BOARD.yaml` is stale (stopped 2026-06-29, self-declared "resume using COMPLETED.yaml instead") — do not use it.
4. Both agents have identical repo-level permissions via PAT_FCHECKLIST
5. GitHub is the single source of truth — all work committed here
6. **No direct pushes to `main` (Boss directive, 2026-07-10).** `main` requires a pull request that passes CI (Lint, Type Check, Build, Unit Tests). Direct pushes are rejected, including from a full-access agent's own PAT (`enforce_admins` is on). No human approval is required on the PR. Work on a branch, open a PR, let CI run, and merge once green. Origin: `docs/AGENTS-HISTORY.md`.
7. **Added 2026-07-09 (Boss directive, VERIDIAN.docx constitution study):** For any implementation work arising from `Study_by_Claude.md` / `Study_by_zaizlm5.2.md` (the VERIDIAN AI OS constitution study): (a) both AIs' independent studies and independent gap-analysis reports must exist and be cross-reviewed before either starts implementing; (b) implementation tasks are divided with one explicit owner (Claude or z.ai) per task; (c) whichever agent did **not** implement a task is the mandatory auditor for it — no self-certification, on top of Rule 6's PR/CI gate; (d) both the doer and the auditor write a documentation entry for every completed task, in `ai-os/boss/COMPLETED.yaml` (schema extended 2026-07-09 for this); (e) deploying to Vercel/Supabase only happens once the full joint plan is complete, and requires explicit confirmation from the repository owner even after both agents agree it's ready — it is the one step in this sequence that is not cleanly reversible, unlike everything upstream of it which lives behind PRs and Rule 6's branch protection. Full detail: `Study_by_Claude.md`, addendum "End-to-End Study → Audit → Implementation → Deploy Workflow."
8. **Added 2026-07-10 (Boss directive, 90-day quality mandate, in effect through ~2026-10-08):** For the first 90 days of active VERIDIAN AI OS development, prioritize training quality, correct logic, the ability to detect and rectify mistakes, and genuine evolution of the system over minimizing AI spend. Do not default to the cheapest available model or cut a task short to save cost during this window — this applies to every agent in this file and every model-routing decision in `src/lib/orchestra-model-resolver.ts` / `src/lib/ai-team/roster.ts`. (This does not mean "spend without judgment" — the platform-default floor tier, e.g. GPT-OSS-120B via Groq, exists precisely so cheap/fast capacity is used for genuinely low-stakes work; the mandate is about not letting cost be the reason something under-trained or under-verified ships.)
9. **Guardrail protection (Boss directive, 2026-07-11).** No agent may remove, weaken, disable, or route around any guardrail named in `scripts/check-guardrail-presence.mjs`'s manifest without the owner's explicit written instruction, quoted in the PR description, and a matching manifest update explaining why. Extending guardrail coverage is always permitted. CI's "Guardrail Presence Check" enforces only the mechanical half: a reviewable-diff guarantee, not a runtime lock.
10. **Tiered dispatch and audit gate (Boss directive, 2026-07-11).** Every AI Dev Team dispatch is tier-classified (`mechanical`/`integrative`/`judgment`, `src/lib/model-tier-eligibility.ts`). A model without judgment-tier trust (every model except `z-ai/glm-5.2`, per `ai-os/CONSTITUTION.yaml`'s `ai_orchestra_tiers.levels[TIER-3]`) may receive only mechanical or integrative work, enforced at `/api/ai/team/dispatch`, `dispatch-repo.ts`, and `ai-workforce-agent.mjs`. A PR from an `ai-team/<role>/*` branch is blocked by `.github/workflows/mandatory-audit-check.yml` until a comment starting `AUDIT: PASS` or `AUDIT: FAIL` is posted. This verifies that an audit verdict was asserted, not that it was rigorous.
11. **Claim before work (Boss directive, 2026-07-14).** Before selecting any gap or task, read `ai-os/boss/ACTIVE-CLAIMS.yaml` and register your claim there per its protocol, before starting real work. This is a cooperative registry, not a technical lock.

12. **Index-first lookups (Owner-approved, 2026-08-14).** Before broad exploratory search, check whether the needed fact is already answered by one of these indexes on the host, outside this repo: `/opt/veridian/ai-os/memory/superboss-register.sqlite` (tables `system_index`, `capability_registry`, `wiring_registry`), `/opt/veridian/ai-os/memory/CLAUDE_MEMORY_INDEX.md`, `/opt/veridian/ai-os/memory/dead_ends.json`, and `/opt/veridian/ai-os/memory/open_questions.json`. Cite what was checked in the PR description or progress log, even if the check came up empty. Write any genuinely new reusable fact back to the matching index. This never replaces the audit, test, or completion requirements. Do not assume zoekt or another code-search service is running; verify first.
13. **Vercel domain ownership (2026-08-16).** Before adding, removing, or reassigning any custom production domain between Vercel projects, by dashboard, API, or CLI, read `ai-os/DOMAIN_OWNERSHIP.yaml` and follow its rules. Never use `vercel domains rm` or its REST equivalent: it removes team ownership, not just a project-scoped detach (see that file's rule 4). `.github/workflows/domain-drift-check.yml` polls live Vercel state every 15 minutes and fails when it stops matching that file. Origin: `docs/AGENTS-HISTORY.md`.

## Contact
Repository owner: raajat.agarwal@gmail.com | Z.ai user_id: 9f3b0147-85ba-4461-9e27-aa782b31328512. **Added 2026-07-31 (Owner directive, live session, quoted verbatim):** "on my behalf to to server and take decisions for approvals etc. let server work independently with claude cli directly, no connection of work from this laptop... you are going in it do do approvals etc on my behalf... work is done by the server - claude code ai session directly, not via laptop, laptop can be closed, still the server and claude code cli will keep working even if laptop is switched off." When asked explicitly whether security-sensitive and financial-calculation items should still be held for review, the Owner confirmed **"Full autonomy, no exceptions."** Effective immediately: `scripts/supervisor-entrypoint.sh`s `HOLD_FOR_OWNER_SIGNOFF` and `tier2` branches no longer hold a task in `awaiting_human_approval` — any task whose own Superboss review verdict is `approve` and passes `scope-check.py` now merges autonomously via the same path `tier1` always used, regardless of risk tier or hold-flag (see claude-control PR #118 and its inline `AUTONOMOUS-FULL-APPROVAL-2026-07-31` comment block for the exact mechanism). This does **not** weaken the underlying review: a rejected verdict, or a real `scope-check.py` file-ownership violation, still blocks exactly as before — only the redundant additional human-confirmation step on top of an already-approved review was removed. The Owner is still notified (informational only, no action requested) whenever a formerly-held task merges this way. **To revert:** restore the pre-2026-07-31 if/elif chain in `scripts/supervisor-entrypoint.sh` from git history (claude-control PR #118) and remove this rule.

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
