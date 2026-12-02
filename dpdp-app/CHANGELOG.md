# VERIDIAN DPDP site: changelog

Newest first. One entry per release: version, release date, then what / why / where / how / logic / input / output / tests.

## 0.2.1 - 2026-12-01 (PATCH) - Search engines are told dpdp.veridian-aios.com

`released` is the date of this release record. This entry does not say that it has been deployed.

**Why.** Owner order, 1 Dec 2026: the DPDP product is at `dpdp.veridian-aios.com`, and `veridian-aios.com` and `www.veridian-aios.com` redirect to it. This settles the open item in `DEPLOY.md` section 6. The canonical tags named the redirecting apex.

**What.** Canonical, `og:url`, `og:image`, `twitter:image`, JSON-LD `@id`/`url`/`logo`, the sitemap, the `robots.txt` Sitemap line, `llms*.txt` and the facts file's `site` and `company_site` now say `https://dpdp.veridian-aios.com`. The IndexNow ping and the two canonical checks of the live smoke follow.

**Guard.** "One public host" used to refuse any address on `dpdp.`. It now refuses an address on `dpdp.` that points into a private prefix (`/app/`, `/act/`, `/unsubscribe/`, `/copy/`, `/p/`, `/ai/`). The legacy `app.` host is still refused everywhere, and tests also refuse indexing tags that name the old apex.

**Not changed.** No Cloudflare redirect or setting. Sign-in, magic-link, payment-return, AI work link and e-mail link addresses (they use `SITE_ORIGIN` or their own constants, not `PUBLIC_ORIGIN`). The share link (`brand.share_url`, `https://veridian-aios.com/`), which redirects and keeps `?ref=`. The visible "Website" line in the Disclaimer. `scripts/site-health.mjs` and the live-smoke workflow's apex run. Payment-test links.

**Tests.** The pinned host tests were moved to the new value.

## 0.2.0 - 2026-11-30 (MINOR) - Home message and logo on top of main

`released` is the date of this release record. This entry does not say that it has been deployed.

**What.**
- **Home message** for firms (owner orders 24, 25 and 28 Nov): DPDP is regular data hygiene, Discover / Decide / Do, the two Partner kinds, one way in ("Become a partner firm"). The organisation-direct door stays hidden behind `ORG_DIRECT_ENABLED`.
- **Gentler wording** (audit of PR 2219): firms "can help" in place of "will be needed"; no statement that a client cannot confirm its own work or that the first talk is easy.
- **Logo:** new shield mark (option C; options A and B kept in `brand/logo-options/`) in `logo.svg`, `logo-mark.svg`, `logo.png`, `og-image.png`, the favicons, the touch icon and the app icons.
- **Address:** PR 2219 proposed naming `veridian-aios.com` as the main address. That is withdrawn: on 30 Nov that host answered 301 to `dpdp.veridian-aios.com`. Canonical tags still name the apex, as main has them (open owner decision, see `DEPLOY.md` section 6).
- **Facts file:** `data/veridian-facts.yaml` is main's version 2 with one change (the home page's one-line summary for `llms.txt`): its first sentence names `dpdp.veridian-aios.com`, and main's corrected claims are kept ("Each control names the law it comes from ... or is marked as good practice"). PR 2219's version 3 is not carried over.
- **Weekly screens:** main's Identify, Classify, Prove screens are the weekly routine in the app. The earlier Discover / Decide / Do app panel and its draft migration 0760 are removed. The home page still uses the words Discover, Decide, Do (open owner decision).
- **Also carried from the same branch line, not on main before:** firm and client dashboards, the Moneypenny chat mount point, and the optional mail pass-through in `dpdp-inbound-mail` (off unless `MARKETING_FORWARD_TO` is set).
- **Sign-in and payment code:** as on main.

- **Organisation sign-up is closed while `ORG_DIRECT_ENABLED` is false:** the app refuses to open an organisation account; `/dpdp-institution/` answers 302 and `/dpdp-institutions` 301 to `/partner/`; the page is `noindex` and left out of the sitemap and `llms` files. An organisation link now shows a note and the professional choice, not a ready Firm form.
- **Organisation offer removed from public text:** the Organisation row on `/pricing/` (existing organisation accounts see their price in the app), the link on the 404 page, and the home summary in `llms.txt`.
- **Home page sections removed** (with their tests): the sample DPDP file card, the tagline band, "All your questions", the firm contact block and the two-door chooser.
- **Dashboards:** "Done this week" is now "All three steps done" (it was never limited to a week). The Age column and "Oldest pending" show for a firm only when the data has a date (the server sends none today); the home page no longer says the firm sees how old each item is.
- **Wording:** no mention of an e-mail invitation (nothing is e-mailed when a client is added).
- **Live smoke check** follows the switch and the new home headline.
- **Mail pass-through** (Edge Function, not shipped by the site deploy): only the webhook forwards, never the reconcile job; the copy says it is plain text and names attachments it leaves out.

**Why.** PR 2219 failed audit: it sat on an already-merged base and lacked main's corrections and weekly screens.

Audit of PR 2222 (head `bd1931013`) is the source of the organisation, dashboard, invitation, smoke and mail points above.

**Tests.** The unit and mock end-to-end checks run in CI on the pull request.

## 0.1.0 - 2026-11-28 (MINOR) - Home page speaks to CA, CS, audit and law firms

**What.** The home page hero and the sections below it were rewritten in firm language.
- Hero: new short headline, a subline that keeps the "not an IT problem, regular data hygiene, apart from the IT team" idea, and two buttons: "Become a partner firm" (/partner/) and "See how it works" (#how).
- New section "Why CA, CS, audit and law firms will be needed to Discover. Decide. Do." (5 cards; reworded in 0.2.0).
- New section "How it can evolve a practice and add another service" (5 cards, a link to /pricing/, and the partner button).
- Kept: nav, Free AI assistant, Sales Partner, Sign in, the three words Discover / Decide / Do, the weekly text, the 3 steps, the two Partner kinds, the Terms line.

**Why.** Owner order, 28 Nov 2026: the whole message should speak to CA, CS, audit and law firms (the Partner door).

**Where.** `src/lib/home-copy.mjs` (all copy), rendered by `scripts/generate-home.mjs` into `index.html` between the `home-firm-first` markers; `src/home.css` (styles at the end); `public/llms-full.txt` (regenerated); `public/version.json` (new); `package.json` version.

**How.** Edit the copy module, run `node scripts/generate-home.mjs` and `node scripts/generate-public-facts.mjs`. The hero rewrite of 28 Nov itself added no script, image, font or dependency (the logo images changed separately, see 0.2.0). Page weight grows by a few kilobytes of text and 14 lines of CSS.

**Logic.** Every claim is taken from the product as it is: each client is added by name and followed in one place (no client e-mail is sent today, so none is claimed); nothing to install and no client system connected; a dated record at each step; plans priced by client count (shown on /pricing/, no amount printed on the home page); VERIDIAN keeps the record and the firm gives professional judgement. Left out on purpose, because the repo does not support it: white-label, any fee amount, any commission figure, any certification promise, any legal duty to audit. House rules kept: no "my" or "your", sentences of 22 words or fewer, no tick box, no banned claim word, no penalty figure, no date. The hero rewrite of 28 Nov itself left title, meta description, Open Graph and JSON-LD as they were on its branch.

**Input.** Owner order and the copy in `HOME_COPY`.

**Output.** Home page HTML (static), `llms-full.txt`, `version.json`.

**Tests.** `bun test --isolate src/lib` (home-copy.test.ts rewritten for the new copy; public-surface.test.ts h1, button and link allow-list updated); e2e specs `home-firm-first` and `agent-by-role` updated for the new h1 and button names (run after a mock build, not run on the boss laptop). Static checks: HTML tag balance, link targets, colour contrast of the new CSS (same tokens as the existing sections).

### 0.1.0 audit fix (28 Nov 2026, PR 2221 AUDIT: FAIL)
Copy only. Removed the false claim that each client gets an e-mail invitation (the add-client step says nothing is e-mailed yet), in the evolve card and in step 2 of "How it works". Softened two opinions: "Clients can look to...", "Many clients may look for...". Dashboard wording removed from the firm sections. Tests re-pinned.

## 0.0.1 - before 2026-11-28

Firm-first home page (home-message branch, 25 Nov 2026). Not versioned until now.
