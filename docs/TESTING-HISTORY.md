# Testing history: compliance-tracker

Last updated 17 Dec 2026.

Repo: `FChecklist/compliance-tracker`, default branch `main`. Local clone HEAD at collation: `26a54815a` (merge of PR #2232, 11 Dec 2026).
Product code in the owner's registry: CMPL (Veridian compliance-tracker, related to P08 Projexa). The DPDP live smoke workflow in this repo checks the DPDP host and is also part of P07.

## 1. Scope and sources

- **Window:** 18 Oct 2026 to 17 Dec 2026. Registry dates are as written in `tests.csv`. CI dates are UTC.
- **Coverage limit:** the GitHub run list for this repo returned the full 1000-run cap, and its oldest run is 30 Oct 2026. Runs from 18 to 29 Oct 2026 were not fetched, so every CI count in this document is a lower bound.
- **Master note (source of truth for the collation):** https://github.com/FChecklist/ops-register/blob/docs/testing-60-days-2026-12-17/portfolio/TESTING-COMMON-2026-12-17.md (sections 9, 15, 19, 20).
- **Registry rows used:** `tests.csv` rows 46, 53, 69, 92, 93, 94, 135, 136, 147 (the registry file is `C:/ct/ops-reg-testing/tests.csv` on the collation machine; row numbers are file line numbers).
- **CI source:** per-repository run data collected on 17 Dec 2026 with `gh run list` (1000 runs, see the coverage limit above). No test suite was re-run for this document.
- **Layers:** unit, integration, e2e, browser/UI, API, security, performance, independent audit, live smoke check. Each row below names its layer. `unverified` means the source does not give that value.

## 2. Dated test and check runs

| Date | Layer | What | Count or result | Commit | Source |
|---|---|---|---|---|---|
| 2026-12-11 | unit | CI "Unit Tests" job, run 48779948299: R-63 firm-client-portal (2 tests), R-A4 scope route (3), R-A6 dependency pins (5), R-C03 documents (2) | All pass. Whole job reported as 20777 tests (registry count) | 26a54815a | tests.csv rows 69, 92, 93, 94; https://github.com/FChecklist/compliance-tracker/actions/runs/48779948299 |
| 2026-12-12 | unit (partner laptop, not CI) | compliance-tracker-p08 unit files: R-63, R-A4, R-A6, R-C03 | 12 tests: 11 pass, 1 fail (firm-client-portal, R-63). Registry rules the CI run authoritative | 26a54815a | tests.csv row 53; local log path recorded in the row, not opened |
| 2026-12-11 | integration (projexa-api edge parity) | projexa-api edge parity suite, recorded against this repo | 3996 pass, 0 fail. Audit item Q5 failed and was accepted as a listed v1 route gap | eaa47b8e4 | tests.csv row 46 |
| 2026-12-17 | CI governance check | "Sentinel Governance Checks", latest run | success | 38d83fa4b | repo run data; run 49975380464 |
| 2026-12-17 | CI | "CI", latest run (branch fix/r40-projexa-service-key) | success | 38d83fa4b | tests.csv row 136; run 49975380494 |
| 2026-12-17 | live smoke check | "DPDP live smoke" on main, latest run (dpdp-app/scripts/live-smoke.mjs against the signed-in app host) | failure at the live-smoke step (60 of 60 runs in window failed) | 26a54815a | tests.csv rows 135, 147; run 50044470837 |
| 2026-12-17 | live check (uptime) | "Uptime alarm", latest run | failure (31 of 150 failed in window) | 26a54815a | run 50089096236 |
| 2026-12-17 | live check (domain) | "Domain Ownership Drift Check", latest run | failure (150 of 150 failed in window) | 26a54815a | run 50106976864 |
| 2026-12-17 | live check (PROJEXA monitor) | "PROJEXA prepare monitor", latest run | success (16 of 148 failed in window) | 26a54815a | run 50095257250 |
| 2026-12-17 | live check (DPDP site) | "DPDP site health", latest run | failure (42 of 138 failed in window) | 26a54815a | run 50057237655 |
| 2026-12-04 | CI (dpdp-app deploy) | "dpdp-app deploy (Cloudflare Pages only)", latest run | success (12 of 12 in window) | d6c05ae13 | run 47264686581 |
| 2026-12-11 | CI (dpdp-app) | "dpdp-app", latest run on branch fix/dpdp-mail-139-combined-2026-12-11 | success (63 success, 15 failure, 3 cancelled in window) | 9eaaa33ae | run 48793381438 |
| 2026-11-02 | CI (layer unverified) | "dpdp-first-visit-shots", branch claude/dpdp-first-visit-shots, latest run | success (2 of 2 runs in window). Test count unverified | 7b5675c5b | run 41434591386 |
| 2026-12-09 | CI (AI prompt evals) | "AI Prompt Evals", branch phase2/integration | cancelled (1 run in window, no result) | 1842bc2bc | run 48234847683 |

Audits: no independent audit row for this repo was found in the master note (section 16 names no audit for it). The 324 audit rows in `audits.csv` were not checked row by row for this repo, so audit coverage is `unverified`.

Security: `codeql.yml` exists in the repo, but the window run data has no CodeQL runs. No SAST, DAST or pen-test record exists in the registry for this repo (master note section 20).

Performance: no performance test row for this repo in the window (`unverified`: none recorded).

End-to-end and browser/UI: the repo has `browser-ux-test.yml` and `projexa-boq-playwright.yml`. The window run data for them was not in the collation, so their results are `unverified`.

## 3. CI run counts per workflow in window (18 Oct to 17 Dec 2026)

Source: per-repository run data, 17 Dec 2026. Counts are lower bounds (see section 1).

| Workflow | Runs | Success | Failure | Cancelled or skipped | Oldest to newest (UTC) |
|---|---|---|---|---|---|
| Domain Ownership Drift Check | 150 | 0 | 150 | 0 | 30 Oct to 17 Dec 2026 |
| Uptime alarm | 150 | 119 | 31 | 0 | 30 Oct to 17 Dec 2026 |
| PROJEXA prepare monitor | 148 | 132 | 16 | 0 | 30 Oct to 17 Dec 2026 |
| DPDP site health | 138 | 96 | 42 | 0 | 30 Oct to 17 Dec 2026 |
| CI | 102 | 64 | 29 | 9 | 30 Oct to 17 Dec 2026 |
| Sentinel Governance Checks | 102 | 102 | 0 | 0 | 30 Oct to 17 Dec 2026 |
| dpdp-app | 81 | 63 | 15 | 3 | 2 Nov to 11 Dec 2026 |
| DPDP live smoke | 60 | 0 | 60 | 0 | 30 Oct to 17 Dec 2026 |
| Claude Code | 21 | 0 | 0 | 21 | 30 Oct to 11 Dec 2026 |
| Dependabot Updates | 18 | 7 | 11 | 0 | 30 Oct to 11 Dec 2026 |
| Deploy (prebuilt) | 15 | 0 | 0 | 15 | 2 Nov to 11 Dec 2026 |
| dpdp-app deploy (Cloudflare Pages only) | 12 | 12 | 0 | 0 | 2 Nov to 4 Dec 2026 |
| dpdp-first-visit-shots | 2 | 2 | 0 | 0 | 2 Nov 2026 |
| AI Prompt Evals | 1 | 0 | 0 | 1 | 9 Dec 2026 |

Totals in window: 1,000 runs fetched, all in window by date filter.

## 4. Latest run per workflow

| Workflow | Date and time (UTC) | Commit | Branch | Conclusion | Run URL |
|---|---|---|---|---|---|
| Domain Ownership Drift Check | 17 Dec 2026 16:55 | 26a54815a | main | failure | https://github.com/FChecklist/compliance-tracker/actions/runs/50106976864 |
| Uptime alarm | 17 Dec 2026 15:30 | 26a54815a | main | failure | https://github.com/FChecklist/compliance-tracker/actions/runs/50089096236 |
| PROJEXA prepare monitor | 17 Dec 2026 15:59 | 26a54815a | main | success | https://github.com/FChecklist/compliance-tracker/actions/runs/50095257250 |
| DPDP site health | 17 Dec 2026 12:52 | 26a54815a | main | failure | https://github.com/FChecklist/compliance-tracker/actions/runs/50057237655 |
| CI | 17 Dec 2026 04:24 | 38d83fa4b | fix/r40-projexa-service-key | success | https://github.com/FChecklist/compliance-tracker/actions/runs/49975380494 |
| Sentinel Governance Checks | 17 Dec 2026 04:24 | 38d83fa4b | fix/r40-projexa-service-key | success | https://github.com/FChecklist/compliance-tracker/actions/runs/49975380464 |
| dpdp-app | 11 Dec 2026 13:34 | 9eaaa33ae | fix/dpdp-mail-139-combined-2026-12-11 | success | https://github.com/FChecklist/compliance-tracker/actions/runs/48793381438 |
| DPDP live smoke | 17 Dec 2026 11:40 | 26a54815a | main | failure | https://github.com/FChecklist/compliance-tracker/actions/runs/50044470837 |
| Claude Code | 11 Dec 2026 13:35 | 26a54815a | main | skipped | https://github.com/FChecklist/compliance-tracker/actions/runs/48793480328 |
| Dependabot Updates | 11 Dec 2026 23:22 | 26a54815a | main | success | https://github.com/FChecklist/compliance-tracker/actions/runs/48897262745 |
| Deploy (prebuilt) | 11 Dec 2026 12:11 | 26a54815a | main | skipped | https://github.com/FChecklist/compliance-tracker/actions/runs/48779948251 |
| dpdp-app deploy (Cloudflare Pages only) | 4 Dec 2026 04:11 | d6c05ae13 | main | success | https://github.com/FChecklist/compliance-tracker/actions/runs/47264686581 |
| dpdp-first-visit-shots | 2 Nov 2026 11:10 | 7b5675c5b | claude/dpdp-first-visit-shots | success | https://github.com/FChecklist/compliance-tracker/actions/runs/41434591386 |
| AI Prompt Evals | 9 Dec 2026 05:17 | 1842bc2bc | phase2/integration | cancelled | https://github.com/FChecklist/compliance-tracker/actions/runs/48234847683 |

The latest run of the "DPDP live smoke" and "Domain Ownership Drift Check" workflows is red on main. The latest "CI" run is green on the fix branch, not on main.

## 5. Known failures and flaky results

**Owner-named (master note section 15):**
- **DPDP live smoke on main.** Run 50044470837, SHA 26a54815a, 17 Dec 2026 11:40 UTC. Failed at `node dpdp-app/scripts/live-smoke.mjs` against the deployed DPDP host. 60 of 60 runs in the window failed. Status: open. The cause is not recorded in the sources (`unverified`).

**Recurring red workflows (not named by the owner, from the run data):**
- Domain Ownership Drift Check: 150 of 150 runs failed in the window.
- DPDP site health: 42 of 138 failed.
- Uptime alarm: 31 of 150 failed. The master note (section 20) says the uptime record is not reliable as evidence of uptime.
- CI: 29 failed and 9 cancelled out of 102. The latest run is green.
- dpdp-app: 15 failed and 3 cancelled out of 81.

**Conflicting result (registry row 53 and row 69):**
- Partner-laptop run on 12 Dec 2026 (SHA 26a54815a) recorded 1 fail for firm-client-portal (R-63). The CI run of 11 Dec 2026 on the same SHA recorded both R-63 tests passing (row 69). The registry marks the laptop failure as environmental and treats CI as the authority. Both rows are kept. The local log was not opened.

**Flaky results:** none recorded in the registry for this repo. Whether any red CI run was later green on the same code is `unverified`, because GitHub re-run history is not in the run list.

Test-case counts for the failing runs are `unverified`. Red-run counts are not test-case counts.

## 6. How to run each suite

These are the commands in `package.json` and `README.md`. They were not run for this document.

From `package.json` scripts:
- `bun install` (installs; runs `scripts/install-git-hooks.mjs` through `prepare`)
- `bun run dev` (Next.js dev server on port 3000, writes `dev.log`)
- `bun run build` (Next.js production build)
- `bun run typecheck` (`tsc --noEmit`)
- `bun run lint` (`eslint .`)
- `bun run test:prompts` (promptfoo eval, `promptfooconfig.yaml`; this is the prompt test, not the unit test)
- `bun run check:migration-reversibility`, `bun run check:migration-replay`, `bun run check:dead-code`, `bun run check:duplicate-code`
- `bun run verify:all` (`scripts/verify/verify-all.mjs`)
- `bun run db:migrate`, `bun run db:push`, `bun run db:seed` (database; these write data and are not test commands)

Unit tests: `package.json` has no `test` script. The unit tests run in the CI workflow `.github/workflows/ci.yml` (job "Unit Tests", about 20,777 tests per the registry). The exact command was not read for this document.

Other CI workflows named in the run data: `dpdp-live-smoke.yml`, `dpdp-site-health.yml`, `domain-drift-check.yml`, `uptime-alarm.yml`, `projexa-prepare-health.yml`, `sentinel.yml`, `dpdp-app-ci.yml`, `browser-ux-test.yml`, `ai-prompt-evals.yml`, `codeql.yml`.

## 7. Gaps and open owner steps

**Gaps (what has never been tested, or is not recorded):**
- No live check of the released build of this repo is recorded for the window beyond the failing smoke and monitor runs (master note section 9).
- Real-database runs (owner step D5, per master note section 9) are not done.
- Recall-order item R-C16 is open (owner step D2).
- Security: no SAST, DAST or pen-test record. CodeQL shows no runs in the window data.
- Performance and load: no record.
- Uptime evidence is unreliable while the uptime and drift monitors are red (master note section 20).

**Owner steps still open that concern this repo (master note sections 8 and 19):**
- **A2.** GitHub secret for compliance-tracker. It blocks PR 2230 (R-40). Status: open.
- **A5 and D4.** DPDP owner steps named in master note section 8 (fallback mail address and personal-contact item). They relate to the DPDP live smoke target. Status: open at 17 Dec 2026. Their detail is in master note section 16, which was not re-read for this document.

## 8. Master note

Full collation for all products, with the audit verdict table, known failures and gaps:
https://github.com/FChecklist/ops-register/blob/docs/testing-60-days-2026-12-17/portfolio/TESTING-COMMON-2026-12-17.md
