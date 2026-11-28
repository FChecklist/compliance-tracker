# VERIDIAN DPDP site: changelog

Newest first. One entry per release: version, release date, then what / why / where / how / logic / input / output / tests.

## 0.1.0 - 2026-11-28 (MINOR) - Home page speaks to CA, CS, audit and law firms

**What.** The home page hero and the sections below it were rewritten in firm language.
- Hero: new short headline, a subline that keeps the "not an IT problem, regular data hygiene, apart from the IT team" idea, and two buttons: "Become a partner firm" (/partner/) and "See how it works" (#how).
- New section "Why CA, CS, audit and law firms will be needed to Discover. Decide. Do." (5 cards).
- New section "How it can evolve a practice and add another service" (5 cards, a link to /pricing/, and the partner button).
- Kept: nav, Free AI assistant, Sales Partner, Sign in, the three words Discover / Decide / Do, the weekly text, the 3 steps, the two Partner kinds, the Terms line.

**Why.** Owner order, 28 Nov 2026: the whole message should speak to CA, CS, audit and law firms (the Partner door).

**Where.** `src/lib/home-copy.mjs` (all copy), rendered by `scripts/generate-home.mjs` into `index.html` between the `home-firm-first` markers; `src/home.css` (styles at the end); `public/llms-full.txt` (regenerated); `public/version.json` (new); `package.json` version.

**How.** Edit the copy module, run `node scripts/generate-home.mjs` and `node scripts/generate-public-facts.mjs`. No new script, image, font or dependency. Page weight grows by a few kilobytes of text and 14 lines of CSS.

**Logic.** Every claim is taken from the product as it is: each client is added by name and followed in one place (no client e-mail is sent today, so none is claimed); nothing to install and no client system connected; a dated record at each step; plans priced by client count (shown on /pricing/, no amount printed on the home page); VERIDIAN keeps the record and the firm gives professional judgement. Left out on purpose, because the repo does not support it: white-label, any fee amount, any commission figure, any certification promise, any legal duty to audit. House rules kept: no "my" or "your", sentences of 22 words or fewer, no tick box, no banned claim word, no penalty figure, no date. Title, meta description, Open Graph and JSON-LD are unchanged, so the search baseline does not move.

**Input.** Owner order and the copy in `HOME_COPY`.

**Output.** Home page HTML (static), `llms-full.txt`, `version.json`.

**Tests.** `bun test --isolate src/lib` (home-copy.test.ts rewritten for the new copy; public-surface.test.ts h1, button and link allow-list updated); e2e specs `home-firm-first` and `agent-by-role` updated for the new h1 and button names (run after a mock build, not run on the boss laptop). Static checks: HTML tag balance, link targets, colour contrast of the new CSS (same tokens as the existing sections).

### 0.1.0 audit fix (28 Nov 2026, PR 2221 AUDIT: FAIL)
Copy only. Removed the false claim that each client gets an e-mail invitation (the add-client step says nothing is e-mailed yet), in the evolve card and in step 2 of "How it works". Softened two opinions: "Clients can look to...", "Many clients may look for...". Dashboard wording removed from the firm sections. Tests re-pinned.

## 0.0.1 - before 2026-11-28

Firm-first home page (home-message branch, 25 Nov 2026). Not versioned until now.
