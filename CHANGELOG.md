# Changelog — compliance-tracker

Per `docs/DOCUMENTATION_STANDARDS.md` (R46 P9 seq36): this file is seeded
from **R46 P9 forward (2026-08-24/25)**, the first point this repo had a
written CHANGELOG at all. It is not a reconstruction of every PR in this
repo's history — that would be a large, separate retrofit job (see the
standards doc's own scope note). Newest entry first, grouped by queue seq.

> **Pre-2026-08-24 history** (added 2026-09-01, R66 code-quality
> inspection): for real work before this changelog existed (this repo's
> commit history goes back to at least 2026-06-28), see `TEST_LOG.md`'s
> Wave-numbered entries, the many wave/R-numbered report docs at repo
> root, or `git log` directly — there is no single index for that earlier
> period.

## 2026-12-28: completion percentage role rule on the app routes

- Changing a task completion percentage needs project manager (`manager`) or above on every route and pipeline function that sets it.
- For an API key the rule is applied to the role of the person the key acts for.

## 2026-12-28: projexa-api route table brought level with PROJEXA main

- Changing a task completion percentage, or creating a task above 0%, needs project manager or above.
- The milestone update accepts a description.
- The function is not deployed by this change.

## Unreleased - one interim bill per approved claim (27 Dec 2026)

- **What:** `generateInterimBill()` now takes a per-project transaction lock, and when a progress claim is being invoiced it re-checks and locks the claim row and marks it invoiced in the same transaction as the bill and invoice.
- **Why:** repeated or simultaneous requests must produce one bill (AUD-CTK-02).
- **Database:** no migration.

## December 2026 merges, recorded 2026-12-24

Pull requests merged into `main` from 1 to 24 December 2026, taken from GitHub. Merged does not mean deployed: deployment is unverified for every item here.

DPDP:

- #2223 (2026-12-01, f06af891) dpdp-app 0.2.1: canonical host is dpdp.veridian-aios.com
- #2224 (2026-12-02, 5d5b8f42) dpdp-app 0.2.2: legal-page fixes (India only, rupee sign, no tick boxes, 139 mark, health route)
- #2225 (2026-12-04, d6c05ae1) dpdp-app 0.2.3: Devanagari १३९ mark on every page, kinder words for removing data

Other:

- #2229 (2026-12-10, 0afc89e3) projexa-api edge: POST /api/projects refuses a bad name with 400
- #2232 (2026-12-11, 26a54815) projexa-api edge: schedule and milestone PATCH refuse fields the screens do not send
- #2236 (2026-12-17, 800fc7c1) testing history, 18 Oct to 17 Dec 2026
- #2239 (2026-12-24, eca339d2) @claude GitHub Action pinned to Sonnet 5.5
- #2240 (2026-12-24, b2d3f6a0) pull request checks connect to no database

## R46 P9 seq36 -- documentation standards + this CHANGELOG (this PR, 2026-08-25)
`docs/DOCUMENTATION_STANDARDS.md` (new) + this file (new). Docs-only.

## R46 P9 seq35 -- merge Part C + Part D into docs/AI_WORKFLOW_RAG.md (PR #1371, 2026-08-25)
Merges the six-guardrail audit (seq30) and the L0-L3 flow into one
cross-referenced doc; honestly reports the RAG corpus (Part D) as not yet
built rather than fabricating it. Docs-only.

## R46 P9 seq34 -- real, timestamped end-to-end trace against live production (PR #1370, 2026-08-25)
`architecture/END_TO_END_TRACE.md` (new): 6 real submissions traced through
`projexa-ai.com/api/assistant` -> live `compliance-tracker` backend, with
every DB row re-SELECTed. Found and documented 2 real gaps live:
`reuse_cache` is schema-only (never wired), and a compound `"X and Y"` input
silently drops its second clause with zero `gap_log` entry. Docs-only.

## R46 P9 seq33 -- L2 report_definition artifacts become real, runnable rows (PR #1367, 2026-08-25)
`src/lib/ai/batch/analyse.ts` / `analyse.test.ts`: `runL2Batch()`'s
`report_definition` artifacts are now persisted as real
`compliance.report_definitions` rows (via the existing, already-built
`createReportDefinition()`) when they resolve to a whitelisted
`deterministic_aggregation` shape, instead of only reaching a JSON response
field that the cron route discarded. 12/12 tests pass. 0 new TypeScript
errors (full `tsc --noEmit` run).

## R46 P9 seq44 -- R1-R45 open-items inventory, sourced from live DB queries (PR #1365, 2026-08-25)
`audit/R1_R45_OPEN_ITEMS.md` (new). Cross-confirms this run's own seq35
finding that the RAG corpus (and the rest of the P3-AI phase) was, as of
this date, PENDING with zero attempts. Docs-only. (Not authored by this
session -- listed here because seq35 above cites it as corroborating
evidence and this CHANGELOG's own standard is to record every real R46 P9
change, not only this session's own.)

## R46 P9 seq43 -- document verified MCP/CLI readiness (Vercel, Supabase, GitHub) (PR #1362, 2026-08-25)
Docs-only. (Not authored by this session -- listed for the same reason as
seq44 above.)

## R46 P9 seq30 -- document real L1 guardrail state (2/6 wired, 4 gap) (PR #1363, 2026-08-25)
`ai-os/R46_P9_SEQ30_L1_GUARDRAILS_GAP_ANALYSIS.md` (new). This run's seq35
merges this document's content verbatim into `docs/AI_WORKFLOW_RAG.md`'s
Part C. Docs-only. (Not authored by this session -- listed for the same
reason as seq44/seq43 above.)
