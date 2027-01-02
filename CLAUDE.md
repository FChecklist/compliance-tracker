@AGENTS.md

## Read Before Starting Work

Before doing anything nontrivial in this repo, read these in order — they are the real source-of-truth governance docs and are not optional context:

1. `ai-os/boss/ACTIVE-CLAIMS.yaml` — **read this FIRST, before picking any gap/task**: a real-time registry of what other parallel sessions are actively working on right now, so you don't duplicate or collide with in-flight work. Added 2026-07-14 after the Owner confirmed 4 parallel Claude sessions were running across this codebase simultaneously with no way to see each other's current work. Register your own claim here before starting, per that file's own protocol.
2. `ai-os/CONSTITUTION.yaml` — **read this SECOND, and treat it as THE authority**: as of v2.0 (2026-07-14) this is the single, sole, machine-readable constitution for VERIDIAN AI OS -- every rule, guardrail, and status a prior version of this doc scattered across 9 separate "constitutional" documents now lives here with a stable ID. Those 9 documents (`VERIDIAN_AI_CONSTITUTION.md`, `VERIDIAN_TASK_GOVERNANCE_CONSTITUTION.md`, `VERIDIAN_AUDIT_ORGANIZATION.md`, `VERIDIAN_DMP_DCF_CONSTITUTION.md`, `VERI_CHAT_GOVERNANCE.md`, `MASTER_AI_OS_ARCHITECTURE.md`, `SENTINEL.md`, `ai-os/sentinel/SENTINEL.yaml`, `VAIOS_ARCHITECTURE_STRATEGY.md`) still exist with full narrative reasoning and file:line evidence, each carrying an AUTHORITY NOTE pointing back here -- read them for WHY, read this file for the RULE.
3. `ai-os/OS.yaml` — governance-file index: the one place that lists every other tracking/governance document and what it's actually for.
4. `ai-os/BRAIN.md` — plain-language explainer of what VERIDIAN AI OS is and how it works, grounded in cited files.
5. `ai-os/MASTER-TRACKER.yaml` — the live gap-analysis / open-work tracker (see corrected "AI-OS Rules" note below).
6. `ai-os/SOFTWARE_TEAM.md` — plain-language explainer of the Software Team L0-L5 execution ladder (AIROUTER-01 Phase 2): real dispatch wiring on top of the Mother Router (`src/lib/ai-router/mother-router.ts`), the Instruction Contract/Execution Report task register, and the capability-based routing matrix. Read this before touching `/api/ai/team/dispatch`'s `softwareTeamLevel` path or `src/lib/ai-router/*`. See `ai-os/AI_ORCHESTRA_HIERARCHY.md` for the underlying 4-domain L0-L5 spec this implements Table 1 of, and `ai-os/AIROUTER_SOFTWARE_TEAM_AUDIT_LOG.md` for its 3-round independent-audit record.
7. `ai-os/DOMAIN_OWNERSHIP.yaml` — **read this BEFORE touching any custom domain in the Vercel dashboard or API/CLI, for ANY reason**: the single canonical record of which Vercel project each production domain currently belongs to. Added 2026-08-16 after `projexa-ai.com`/`www.projexa-ai.com` were found reassigned from the `projexa` project to `veridian-compliance-ai` twice (2026-07-27, 2026-08-16) with zero code cause found anywhere on the box — every occurrence was a manual live infra action by a different session with no persisted canonical record to check first. `.github/workflows/domain-drift-check.yml` polls the real Vercel API every 15 minutes and fails fast (Actions tab) the moment live state stops matching this file — it cannot prevent a manual change, but it makes recurrence visible in minutes instead of days.
8. **R72 operative rules (2026-09-04).** Full narrative and evidence: [`docs/CLAUDE-HISTORY-R72-R87.md`](docs/CLAUDE-HISTORY-R72-R87.md) (items 8–11, verbatim).
   - No local database is possible on this machine. Verify DB work against the live Supabase project. Verify a connection by actually connecting (for example `select current_user`), not by inspecting the value.
   - `DATABASE_URL`, `APP_RUNTIME_DATABASE_URL`, and `NEXT_PUBLIC_SUPABASE_*` must all reference `pcrjmlpuqsbocqfwoxod`. `evpckeuxgvahguwsaeul` in this repo is a bug, not a design.
   - `src/lib/db/schema.ts` is not authoritative for `memory_records`, `embeddings` (missing `quarantined`), `compliance.engagements`, or `compliance.tenant_memory_profile`. Reconcile before those tables take real writes. `drizzle/meta/_journal.json` is behind the migration files (0546–0550 unregistered).
   - Any real deploy follows `R72_DEPLOY_RITUAL.md`. `node scripts/pre-deploy-gate.mjs` must exit 0 first.
   - R65–R72 pushed directly to `main`, which contradicts AGENTS.md Rule 6. Do not treat that as precedent. Treat Rule 6 as binding and ask the owner before assuming otherwise.
9. **R74 operative rules (2026-09-04).** Narrative: history doc, item 9.
   - Nested `withTenantContext`: a function that opens its own transaction must not be called from inside another open one, including across files through a call chain. Any new service function that calls `withTenantContext` needs a `*WithDb(db: TenantDb, ...)` variant from the start. Canonical example: `isBranchEnabledForOrgWithDb` in `product-branch-service.ts`.
   - A Sumeet requirement is CLOSED only when all six R74-RULING-03 conditions hold: (a) a committed, re-runnable test; (b) it exercises the real surface; (c) it was observed to FAIL when the behaviour is broken (plant the break, confirm the failure, revert, confirm the diff is empty); (d) it passes on a recorded commit SHA; (e) it asserts the outcome persisted by re-reading it; (f) it is recorded against the requirement ID with the test file path and run timestamp. Ad-hoc scripts do not count. Reference: `src/app/api/v1/construction/boq/route.test.ts`.
   - Test tenants created by raw SQL need three things: `compliance.org_product_branch_enablements` rows (joined to `platform.product_branches`), a base-currency row in `compliance.erp_currencies`, and a `compliance.users` row (matched by `email` + `org_id`) for each attributed writer.
   - Local dev: a route's first hit can take about 6s (Turbopack compile). Retry once before concluding a route has a real bug.
10. **R75 Part 2 operative rules (2026-09-05).** Narrative: history doc, item 10.
   - The authz count is not a fixed number. `src/lib/supabase/authz-gap-inventory.test.ts` is the source of truth; re-run it before citing any count. Every new mutating route needs a role-family gate or a tracked `EXEMPT_ROUTES` entry with a reason. `KNOWN_OPEN_GAPS` must stay empty.
   - `supabase/migrations/` and `drizzle/` are not the full migration history. The live project has 450+ applied migrations. Do not use the local folders as a from-empty rebuild source.
   - The four construction codeReferences once listed as unfixed were fixed in R75 Part 3 (see the R83 correction in the history doc). Open live item: BOQ-save "did not respond in time" timeouts under concurrent load (R83). Root cause not yet pinned down.
11. **Vercel deploy policy (R76, amended by R87).** Narrative: history doc, item 11.
   - Do not deploy to Vercel from this repo to test anything. Test locally, for example `bun test src/lib/vercel-lockdown.test.ts`. Never set `OWNER_DEPLOY_APPROVAL` or change Vercel settings yourself.
   - Current gate (R87, owner-approved): `vercel.json` has no `git.deploymentEnabled`. The sole gate is `ignoreCommand`. A branch other than exact `main` is skipped. `main` is skipped when the diff touches only `*.md`, `*.jsonl`, `kt/**`, `ai-os/**`, or `.github/**`. `vercel.json` does not read `OWNER_DEPLOY_APPROVAL`. Do not reintroduce `git.deploymentEnabled` glob keys: `*` does not cross `/`, so they silently do nothing.
   - Before committing `vercel.json`, check line endings against `git show HEAD:vercel.json`. It is CRLF.
   - Open: `scripts/pre-deploy-gate.mjs` should run `bun test --isolate` and regenerate its baseline against that run.

# Veridian AI — Agent Context

**Brand:** VERIDIAN AI | **Product:** Veridian AI | **Tagline:** One Portal. One Truth.
**Runtime:** Bun | Next.js 16 App Router | TypeScript strict | Tailwind CSS 4 | shadcn/ui
**Database:** Drizzle ORM + postgres.js → Supabase PostgreSQL (`compliance` schema)
**Auth:** Supabase Auth SSR (`@supabase/ssr`) — middleware-protected app routes

## Structure
- `src/app/(app)/` — authenticated pages (dashboard, compliance, checklists, tasks, reports, penalties, departments, users, audit, settings, team)
- `src/app/api/` — Drizzle-backed API routes (all require auth via `requireAuth()`)
- `src/components/` — UI components (AppSidebar, AppTopbar, DashboardCard, ComplianceChart, DataTable, StatusBadge, SearchCommand)
- `src/lib/db/` — Drizzle schema (hundreds of tables as of 2026-07-14; growing every wave -- do not cite a specific count, check schema.ts directly) + db client
- `src/lib/supabase/` — Supabase client helpers (client.ts, server.ts, auth-guard.ts)
- `public/` — Logo SVGs (logo.svg, logo-dark.svg, logo-mark.svg, logo-compact.svg)
- `ai-os/` — AI-OS governance: `CONSTITUTION.yaml` (the constitution), `MASTER-TRACKER.yaml` (open work), `boss/` (ACTIVE-CLAIMS/COMPLETED/BOARD-stale), `sentinel/`, `registry/`, `audit-tree/`, `system-tree/`, `tree4-unified/`, `engines/` -- see `ai-os/OS.yaml` for what each covers, do not assume this is a small directory
- `drizzle/` — Migration files

## PROJEXA is a SEPARATE repository — do not confuse it with this one

**Added 2026-09-01, after a real multi-hour session confused these two apps and wasted a
full debugging cycle chasing the wrong codebase's UI.** If a task mentions PROJEXA,
PROJEXA-AI.COM, or "Sumeet's requirement", stop and check which repo you actually need
before touching anything here:

- **PROJEXA is its own independent Next.js application, `FChecklist/projexa`** — a
  separate git repo, separate Vercel project (`projexa`, not `veridian-compliance-ai`),
  separate local dev port (**3100**, `bun run dev` in that repo — this repo's dev server
  is 3000 and will NOT show you PROJEXA's UI no matter how it's configured).
- PROJEXA is **not a thin re-skin of this app's pages**. It has its own screens, its own
  component usage, and its own independent UI work-stream (construction/interior-design
  PM screens, "real-screen conversion" waves, etc.) built on top of the shared
  `@fchecklist/veridian-ui-kit` package. Bumping that shared kit's version in THIS repo
  only changes the shared shell components (`AppSidebar`/`AppHeader`) — it does **not**
  retrofit PROJEXA's product-specific screens, and it does not make this repo "become"
  PROJEXA. To see PROJEXA's real, current UI you must clone and run
  `FChecklist/projexa` itself.
- PROJEXA carries no construction/interior-design domain data of its own — that data is
  proxied through this repo's `/api/v1/projexa/*` surface (see PROJEXA's own
  `src/lib/veridian-client.ts`). That data-proxy relationship is real, but it does **not**
  mean the two apps share a frontend or a Supabase project.
- **Two different Supabase projects, easy to mix up:** this repo's `DATABASE_URL` points
  to project `pcrjmlpuqsbocqfwoxod` (named "verdian-ai" in Supabase). PROJEXA's own
  `NEXT_PUBLIC_SUPABASE_URL`/tenant-auth data lives in a **different** project,
  `evpckeuxgvahguwsaeul` (literally named "projexa" in Supabase, `ACTIVE_HEALTHY`) — do
  not assume one project's schema/data tells you anything about the other, and do not
  assume a migration applied to one project reached the other.
- If you're asked to screenshot, demo, or verify "the real UI/UX" for PROJEXA
  specifically: go run `FChecklist/projexa` locally (port 3100), not this repo — verify
  which repo you're actually looking at before reporting anything back.

## Design Tokens
- Navy: #1C2B3A | Saffron: #F5820A | Teal: #0E7C6E | Cream: #FFFDF9
- Fonts: DM Serif Display (headings) + Inter (body)

## Commands
- `bun install` — install dependencies
- `bun run dev` — start dev server (port 3000)
- `bun run build` — production build
- `bun test --isolate` — run the test suite. **Always pass `--isolate`, matching `.github/workflows/ci.yml`** — 27+ route.test.ts files mock `@/lib/supabase/auth-guard` via `mock.module()` without restoring it, which (confirmed via a real repro during the R1-R64 recheck, 2026-08-30) leaks a stale/incomplete mock across files in a bare `bun test` run, causing spurious role-gate test failures that look exactly like a live RBAC bug but aren't (module-chain/route.test.ts's own header comment documents the same root cause independently). `--isolate` gives every test file a fresh module graph, eliminating the leak — bare `bun test` is not a reliable signal on this repo and should not be used to diagnose failures.
- `bun run db:generate` — generate Drizzle migration. Use this for any real schema change bound for production; only covers the `compliance` schema (see drizzle.config.ts's own comment — `platform` schema tables need a hand-written migration).
- `bun run db:push` — push schema to Supabase directly, no migration file. Ad-hoc/local dev only — this codebase has documented real production drift from schema changes applied out-of-band (`drizzle/0245`'s own migration header: "Hand-authored SQL, applied out-of-band via the Supabase MCP"), so a change meant to ship should go through `db:generate` + a committed, reviewed migration instead.
- `bun run db:migrate` — apply migrations (`scripts/apply-migrations.mjs`). Does **not** use drizzle's own migrator, and the difference matters: drizzle-kit decides what to apply by comparing each journal entry's `when` against a single `max(created_at)` watermark, so any migration merged with a timestamp at or below that watermark is skipped *silently and permanently* (exit 0, no output). Three real migrations were dead in production for weeks this way — see `platform.r43_faults` fault_id `E74_MIGRATOR_CURSOR_ORPHANS_MIGRATIONS` and `scripts/migration-ledger.mjs`'s header for the annotated upstream source. This runner instead applies every journal entry that has no row in `drizzle.__drizzle_migrations`, in journal array order, in one transaction, writing the same ledger format drizzle reads. CI enforces the invariant from both sides via `scripts/check-migration-integrity.mjs`: no new migration may carry a backward `when`, and no journal entry may be orphaned.
- `bun run db:seed` — seed database (src/db/seed.ts)
- `bun run check:migration-replay` — replay the whole `drizzle/` folder against a genuinely empty Postgres (PGlite — real Postgres as WASM, no server or Docker) and report where it breaks. **Today it breaks badly and that is expected**: only 50 of 360 entries apply cleanly, first failure at array position 3, because 95 live tables and `compliance.current_org_id()` have no `CREATE TABLE`/`CREATE FUNCTION` anywhere in `drizzle/` — most of this schema was built with `db:push`, which writes nothing to the migration folder. So **the migration folder is not a from-empty build source and never has been**; do not plan a disaster-recovery or new-environment story around `db:migrate` alone until that changes. Tracked as fault_id `E103_MIGRATION_REPLAY_EMPTY_DB_BREAK`; this command is the instrument that makes progress on it measurable rather than arguable.
- `node scripts/pre-deploy-gate.mjs` — **run this before every deploy** (R72 Phase 7). Runs install/typecheck/lint/test/build in sequence, with `NODE_OPTIONS` raised to survive this machine's RAM constraint, and diffs the test run against `known-test-failures-baseline.json` (a real, deterministic, already-proven-pre-existing set of 69 failures — see `claude_log` ids 176/193/198) so a genuinely NEW failure blocks and a known one doesn't. Exit 0 = safe to proceed to `R72_DEPLOY_RITUAL.md`'s deploy step. See that file for the full procedure, including post-deploy checks and rollback.

## Env Vars Required
- `DATABASE_URL` — PostgreSQL connection string (Supabase pooler preferred).
- `NEXT_PUBLIC_SUPABASE_URL` — Supabase project URL.
- `NEXT_PUBLIC_SUPABASE_ANON_KEY` — Supabase anon key.
- `SUPABASE_SERVICE_ROLE_KEY` — Supabase service role (server-side only).

**All four of the above point to the SAME project: `pcrjmlpuqsbocqfwoxod` ("verdian-ai").**
This repo does not have or need a second Supabase project of its own. **Corrected
2026-09-04 (R72 Phase 5/8) — an earlier version of this note (added 2026-08-29) claimed
`NEXT_PUBLIC_SUPABASE_URL`/`NEXT_PUBLIC_SUPABASE_ANON_KEY` should instead point at
`evpckeuxgvahguwsaeul` ("projexa"), citing "real login network requests" as proof. That
was wrong, and resolved decisively rather than just reasserted: `compliance.users`'s own
`auth_user_id` foreign key — this app's actual, self-consistent link from business data to
Supabase Auth — resolves 392 of 414 real `auth.users` rows on `pcrjmlpuqsbocqfwoxod`
itself to real `compliance.users` business rows (full proof:
`platform.claude_log` id 197). A 392-row match on random UUID primary keys is not
explainable any other way. Vercel's own configured Production/Preview/Development env vars
have said `pcrjmlpuqsbocqfwoxod` since this project was created, independent of anything
in this file. The most likely explanation for the 08-29 note: that session tested against
a LOCAL `.env.local` that already had this same `evpckeuxgvahguwsaeul` misconfiguration
(found live, still present, in R72 Phase 5 — see `R72_PARITY_GAP_REGISTER.md` item 2), and
mistook the observed local behavior for the app's real intended architecture without
cross-checking either Vercel's own config or the business schema's own foreign keys.**

**PROJEXA (`FChecklist/projexa`, a genuinely separate app — see the section above) is the
one that legitimately uses `evpckeuxgvahguwsaeul`.** If you are working in THIS repo and a
value points at `evpckeuxgvahguwsaeul`, that is a bug, not an intentional shared-backend
design — fix it back to `pcrjmlpuqsbocqfwoxod` rather than assuming a past session's note
justified it. `vercel env pull .env.local --environment=development` is the fastest way to
get back to Vercel's own authoritative values if `.env.local` ever drifts again.

## Local Dev on Windows — 5 real gotchas (2026-08-29, +2 added 2026-09-04 R72 Phase 3/7, +1 added 2026-09-12)
- **`bun run dev` fails** (`bun: command not found: tee`) — the script pipes through `tee dev.log`, which bun's Windows script runner doesn't support. Run the underlying command directly instead: `node scripts/generate-protected-routes.mjs && bunx next dev -p 3000`.
- **Turbopack panics with `path length ... exceeds max length of filesystem`** if the clone lives at a long/deeply-nested path (e.g. under a deep temp/scratchpad directory). Clone to a short path instead (e.g. `C:\ct\ct`) for any local dev/build work on Windows.
- **Both `bun run build` and `bun run typecheck` OOM under Node's default heap** (~2.1GB V8 old-space limit) on this laptop's 8GB total RAM — confirmed independently in R71 Phase 4 and again in R72 Phase 3/7 (the first draft of `scripts/pre-deploy-gate.mjs` only raised the heap for the build step and still OOM'd on `tsc --noEmit`). Set `NODE_OPTIONS=--max-old-space-size=6144` before running either — `scripts/pre-deploy-gate.mjs` does this automatically for both.
- **`bun run start` is broken** — it runs `bun .next/standalone/server.js`, but `next.config.ts` never sets `output: 'standalone'`, so that file never gets built ("Module not found"). Use `next start` directly instead (serves the same `.next` build fine) until someone decides whether to add `output:'standalone'` or fix the script. Filed, not fixed, in R72 Phase 3 (`claude_log` id 193).
- **Next.js's own background TypeScript checker can leak a 1-2GB+ orphaned process that silently eats this laptop's RAM budget** (found 2026-09-12, RCA in `scripts/windows-dev-process-guard.ps1`'s own header comment). Next spawns a REAL child process for this (`node_modules/next/dist/esm/lib/typescript/runTypeScriptCli.js`'s `spawn(process.execPath, [tscPath, ...args])`) rather than checking in-process — it shows up as `node ".../node_modules/typescript/bin/tsc" --noEmit -p tsconfig.json`, confirmed measured at 1.2–2.3GB resident on this codebase's size. Next's own code tries to clean this child up via `taskkill /pid <pid> /T /F` on Windows, but that cleanup only runs if the *parent* Next process itself gets a graceful exit/SIGINT/SIGTERM — any hard, single-PID kill of the parent (a bare `Stop-Process -Id`/`taskkill /PID <pid> /F` with no `/T`) skips that handler entirely and orphans the child, which then runs indefinitely since nothing is left to signal it. **Permanent fix, not a one-off kill:** always stop a Next dev/prod server on this machine via `powershell -File scripts/windows-dev-process-guard.ps1 -StopPort <port>` (tree-kills whatever owns the port, so no child can outlive it), and run `powershell -File scripts/windows-dev-process-guard.ps1 -Cleanup` any time free RAM looks lower than it should — it only ever touches a `tsc --noEmit` process whose original parent PID is provably dead, so it's safe to run even while other legitimate dev/typecheck work is active. Verified via a real plant-then-restore round trip: reproduced the exact orphan twice (a live tsc process with its parent already exited), confirmed `-Cleanup -WhatIf` detected both without touching the real, live `next start` server running alongside them, then confirmed the real (non-WhatIf) run killed both orphans and left the live server's PID untouched.

## High-Risk Files (Large + Untested)

VERIDIAN Review Framework gap-closure, AI Modification Readiness ([Medium], 2026-07-18): there is no single AI-modification-readiness score for this repo — readiness genuinely depends on which file you're touching. Rather than a fake aggregate number, this section names the concrete heuristic and the current files it flags, so an agent knows to slow down and read more context before editing them, not because a linter is watching but because a mistake here is expensive to catch.

**Heuristic:** a file is high-risk if it is large (roughly 500+ lines) AND has no sibling `*.test.ts`/`*.test.tsx` covering it. Size alone means more surface area to misread; no tests means a bad edit has no automated way to surface itself before a human/agent reviewer notices in a PR diff. Re-derive this list yourself if it looks stale — `git ls-files 'src/**/*.ts' 'src/**/*.tsx'`, sort by line count, check for a same-directory `*.test.ts`/`*.test.tsx` — rather than trusting it blindly; it will drift as the codebase grows.

As of 2026-08-15, the highest-risk files by this heuristic:
- `src/lib/db/schema.ts` (11,500+ lines, untested by nature — it's schema, not logic) — every table in this repo lives in one file; a bad edit here doesn't just break the table you meant to touch, it can silently break Drizzle's generated types for everything downstream, or collide with another in-flight worker's migration number (see `scripts/check-migration-collision.mjs` / the CI job of the same name). Always run `bun run db:generate` and inspect the generated migration before assuming an edit here is safe, and never renumber an existing migration file.
- `src/app/api/mcp/route.ts` (~590 lines, untested) — the MCP protocol entry point (see `MCP_PROTOCOL.md`); a change here can silently break every external MCP client integration at once, not just one API route.
- `src/lib/services/erp-accounting-service.ts` (~590 lines, untested) and `src/lib/services/compliance-service.ts` (~580 lines, untested) — the largest untested files under `src/lib/services/`, the directory most business logic in this repo lives in (see the header-comment convention enforced by `scripts/check-service-header-comments.mjs`); read the file's own header comment and any adjacent smaller, tested sibling service before assuming you understand its invariants.
- `src/lib/activity-log-service.ts` (~510 lines, untested) — feeds the audit trail multiple compliance features depend on being accurate; a silent logic change here doesn't fail loudly, it just makes the audit log quietly wrong.

This list is illustrative, not exhaustive — dozens of large untested `page.tsx`/component files also exist, but front-end pages fail visibly when broken, which is a materially different risk profile than the backend/schema files above failing silently. When in doubt about whether a file you're about to edit qualifies, check line count and test coverage yourself rather than assuming it's safe because it isn't on this list.

**CORRECTED 2026-09-05 (R75 Part 2): the "zero real Playwright E2E coverage, `--pass-with-no-tests`" claim this paragraph used to make is stale and was wrong by the time it was checked.** Real E2E tests exist (an accessibility/WCAG sweep over 5 public pages, plus `e2e/demo-gate-smoke.spec.ts`, R38) and `ci.yml`'s `e2e` job no longer uses `--pass-with-no-tests` (removed once a real test existed — see that job's own comment). They simply hadn't been RUNNING: `e2e` `needs: [build]`, and `build` itself `needs: [lint, typecheck]` — so as long as `Lint` was failing (see the CI-health section elsewhere in this file), `build` and therefore `e2e` were silently SKIPPED on every push, never actually executing, which is why nobody saw their results. The moment Lint was fixed this same day, `build`/`e2e` ran for the first time in a while and immediately surfaced 6 real failures: 5 WCAG color-contrast violations (marketing home, login, pricing, terms, privacy) and 1 `demo-gate-smoke` failure ("the minted session must resolve to a real org") on the sub-test that runs against real production -- consistent with, and further confirming, this session's own BLOCKED reasoning on several `sumeet_requirements` rows (R-01/02/32/40/B1/B2: a real e2e test exists but targets unreachable live prod, since Vercel production is paused per the R72 state above). None of the 6 were fixed here (a real design/CSS pass for the accessibility violations, and the prod-reachability question for demo-gate-smoke, are each their own task) — flagged, not silently left looking green. **Lesson for next time: a job passing 0 times because an upstream dependency always fails looks identical, from the Actions tab's summary view, to a job that was never wired to run at all — check the actual job list on a real run, not just "is there a green check," before trusting a "no E2E coverage" or "this job always passes" claim.**

## AI-OS Rules
- Open tasks/gaps tracked in `ai-os/MASTER-TRACKER.yaml`; closed work logged in `ai-os/boss/COMPLETED.yaml`. `ai-os/boss/BOARD.yaml` is stale (stopped 2026-06-29, self-declared "resume using COMPLETED.yaml instead") — do not use it.
- `ai-os/CONSTITUTION.yaml` is supreme — never bypass a rule in it without the owner's explicit written instruction (see its own `amendment_rule`)
- Dispatch tasks via `repository_dispatch` with event_type: `zai-task` or `claude-task`
- **Corrected 2026-07-14** (this blanket rule was contradicted by this codebase's own established, sanctioned practice — `ai-os/` is edited and merged in nearly every wave, including the PR that shipped this correction): DO NOT edit `.claude/` (session/tooling config, not project content). Edit `CLAUDE.md`/`AGENTS.md`/`SENTINEL.md`/`ai-os/` freely when the task genuinely calls for it (as most gap-closure and governance work does) — the real protections that matter are `AGENTS.md` Operating Rule 9 (no guardrail weakened without explicit owner sign-off + a manifest update) and Rule 6 (no direct push to `main`, PR/CI gate applies to every file in this repo, no exceptions for these paths).
- DO NOT commit `.env` files
- All API routes MUST use Drizzle — zero Prisma imports
- All API routes MUST call `requireAuth()` from `@/lib/supabase/auth-guard`
