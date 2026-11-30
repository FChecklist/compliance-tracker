# KNOWLEDGE: the firm-language home page (v0.2.0, 30 Nov 2026; first written for v0.1.0, 28 Nov)

- All home copy is in `src/lib/home-copy.mjs`. Never edit the generated block in `index.html` by hand: run `node scripts/generate-home.mjs`.
- Order on the page: hero (h1, subline, two buttons) - strip - Discover/Decide/Do + weekly - How firms can help - How it can evolve a practice - 3 steps (#how) - Two ways to become a Partner.
- Claims allowed: only what the product does today (see CHANGELOG "Logic"). Not allowed: white-label, fee amounts, commission, certification, "will be audited by law".
- The "your" rule: the page never says my / your. The owner's wording "your clients" is written as "clients" / "the firm".
- Payments: this page prints no price. Pricing sits on /pricing/ (seller IT Services by Rajat Agarwal; online payment through Razorpay as that page says).
- Not legal advice: the disclaimer in the footer and /disclaimer/ stay as they are.
- Release record: `package.json`, `public/version.json` and `CHANGELOG.md` carry the same version.
- Wording stays gentle: "can help", "may". No claim that a firm is required, and no agree tick box.
- Logo (0.2.0): shield mark option C, source `public/logo-mark.svg`; re-render the PNG icons with `brand/app-icons.html` and `brand/social-images.html` after a change.
- Address (0.2.0): the facts file names `dpdp.veridian-aios.com`. The apex answered 301 to it on 30 Nov; canonical tags still name the apex (open owner decision).
- Organisation path is off: no price row, link or summary for it on public pages (`src/lib/org-direct.test.ts` checks).
- Facts file: version 2; only the home summary line differs from main. Do not claim every control is mapped to law; some are marked as good practice.
- In the app the weekly routine is Identify, Classify, Prove (`src/components/IcpWeek.tsx`); the home page words are Discover, Decide, Do.
