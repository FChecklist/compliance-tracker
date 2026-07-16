/// <reference types="bun-types" />
// VERIDIAN Review Framework Wave B (2026-07-16): tests normalizeAccountName/
// extractDomain/scoreAccountDuplicate/isDuplicateContact directly -- the
// pure predicates findDuplicateAccountCandidates() delegates to -- rather
// than exercising the DB-backed service functions end-to-end, matching this
// repo's established pattern of not touching withTenantContext/a live DB
// from a .test.ts file (see approval-workflow-service.test.ts's and
// task-service.test.ts's own notes on this; crm-service.ts itself has no
// existing .test.ts to follow, so this file establishes the same
// pure-predicate convention for the CRM module).
import { describe, expect, test } from "bun:test"
import { normalizeAccountName, extractDomain, scoreAccountDuplicate, isDuplicateContact } from "./crm-accounts-service"

describe("normalizeAccountName -- fuzzy company-name matching", () => {
  test("lowercases and trims", () => {
    expect(normalizeAccountName("  Acme Retail  ")).toBe("acme retail")
  })

  test("strips a 'Pvt Ltd' suffix", () => {
    expect(normalizeAccountName("Acme Retail Pvt Ltd")).toBe("acme retail")
  })

  test("strips a 'Private Limited' suffix and punctuation", () => {
    expect(normalizeAccountName("Acme Retail Private Limited.")).toBe("acme retail")
  })

  test("'Acme Retail Pvt. Ltd.' and 'ACME RETAIL PRIVATE LIMITED' normalize identically", () => {
    expect(normalizeAccountName("Acme Retail Pvt. Ltd.")).toBe(normalizeAccountName("ACME RETAIL PRIVATE LIMITED"))
  })

  test("strips 'Inc'/'LLC'/'Corp' suffixes", () => {
    expect(normalizeAccountName("Globex Inc")).toBe("globex")
    expect(normalizeAccountName("Initech LLC")).toBe("initech")
    expect(normalizeAccountName("Umbrella Corp.")).toBe("umbrella")
  })

  test("empty/whitespace-only input normalizes to an empty string", () => {
    expect(normalizeAccountName("   ")).toBe("")
    expect(normalizeAccountName("")).toBe("")
  })

  test("does not strip a suffix-like substring that isn't a whole word", () => {
    // "Coalition" contains "co" but is not the "Co" legal suffix -- word
    // boundaries in the suffix regex must prevent a false strip.
    expect(normalizeAccountName("Coalition Ventures")).toBe("coalition ventures")
  })
})

describe("extractDomain -- website normalization for dedup matching", () => {
  test("extracts the bare domain from a full URL with path", () => {
    expect(extractDomain("https://www.acme.com/about")).toBe("acme.com")
  })

  test("adds a scheme to a bare domain before parsing", () => {
    expect(extractDomain("acme.com")).toBe("acme.com")
  })

  test("strips a leading www.", () => {
    expect(extractDomain("http://www.acme.com")).toBe("acme.com")
  })

  test("returns null for empty/whitespace input", () => {
    expect(extractDomain("")).toBeNull()
    expect(extractDomain("   ")).toBeNull()
    expect(extractDomain(undefined)).toBeNull()
    expect(extractDomain(null)).toBeNull()
  })

  test("returns null for unparseable input", () => {
    expect(extractDomain("http://")).toBeNull()
  })
})

describe("scoreAccountDuplicate -- merge/dedup candidate scoring", () => {
  test("scores 100 for a matching website domain even with different names", () => {
    const score = scoreAccountDuplicate(
      { name: "Acme Retail", website: "https://acme.com" },
      { name: "Acme Retail Group", website: "www.acme.com" }
    )
    expect(score).toBe(100)
  })

  test("scores 95 for an exact normalized-name match with no website", () => {
    const score = scoreAccountDuplicate({ name: "Acme Retail Pvt Ltd" }, { name: "ACME RETAIL PRIVATE LIMITED" })
    expect(score).toBe(95)
  })

  test("scores 70 for a substring containment match", () => {
    const score = scoreAccountDuplicate({ name: "Acme Retail" }, { name: "Acme Retail India" })
    expect(score).toBe(70)
  })

  test("scores 0 for genuinely unrelated names with no website", () => {
    const score = scoreAccountDuplicate({ name: "Acme Retail" }, { name: "Globex Manufacturing" })
    expect(score).toBe(0)
  })

  test("mismatched website domains do not themselves force a 0 -- name similarity still counts", () => {
    const score = scoreAccountDuplicate(
      { name: "Acme Retail Pvt Ltd", website: "acme.com" },
      { name: "Acme Retail", website: "acme.co.in" }
    )
    expect(score).toBe(95)
  })
})

describe("isDuplicateContact -- email-based contact identity match", () => {
  test("flags a case-insensitive email match", () => {
    expect(isDuplicateContact({ email: "Rahul@Acme.com" }, { email: "rahul@acme.com" })).toBe(true)
  })

  test("does not flag when either side has no email", () => {
    expect(isDuplicateContact({ email: null }, { email: "rahul@acme.com" })).toBe(false)
    expect(isDuplicateContact({ email: "rahul@acme.com" }, { email: undefined })).toBe(false)
  })

  test("does not flag different emails", () => {
    expect(isDuplicateContact({ email: "rahul@acme.com" }, { email: "priya@acme.com" })).toBe(false)
  })
})
