# KNOWLEDGE: the firm-language home page (v0.1.0, 28 Nov 2026)

- All home copy is in `src/lib/home-copy.mjs`. Never edit the generated block in `index.html` by hand: run `node scripts/generate-home.mjs`.
- Order on the page: hero (h1, subline, two buttons) - strip - Discover/Decide/Do + weekly - Why firms will be needed - How it can evolve a practice - 3 steps (#how) - Two ways to become a Partner.
- Claims allowed: only what the product does today (see CHANGELOG "Logic"). Not allowed: white-label, fee amounts, commission, certification, "will be audited by law".
- The "your" rule: the page never says my / your. The owner's wording "your clients" is written as "clients" / "the firm".
- Payments: this page prints no price. Pricing sits on /pricing/ (seller IT Services by Rajat Agarwal; online payment through Razorpay as that page says).
- Not legal advice: the disclaimer in the footer and /disclaimer/ stay as they are.
- Release record: `public/version.json` and `CHANGELOG.md`.
