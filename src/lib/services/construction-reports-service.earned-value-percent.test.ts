/// <reference types="bun-types" />
// Phase 2 group 2, R-51 (SUMEET_113_AUDIT_group2.md): the earned-value path
// returned measured quantity whenever ANY existed and ignored a logged
// percentage, so the dashboard disagreed with the progress screen. The
// screen's rule (work-progress-report.ts): a SNAPSHOT (percent-basis) reading
// REPLACES delta quantity for the line; DELTA rows are additive quantity.
// foldProgressAcrossRevisions() now applies the same rule before
// computeEarnedValue() runs, so every caller (report, dashboard batch,
// single-project SQL) agrees.
import { describe, expect, test } from "bun:test"
import { computeEarnedValue, foldProgressAcrossRevisions, type EvLineItem, type ProgressSourceRow } from "./construction-reports-service"

const ITEMS: EvLineItem[] = [{ id: "r", parentLineItemId: null, rate: 10, amount: 1000, breakdownPercentage: null }]
const REFS = [{ id: "r", boqId: "b1", itemCode: "1.1" }]
const row = (over: Partial<ProgressSourceRow>): ProgressSourceRow => ({
  lineId: "r", boqId: "b1", itemCode: "1.1", qty: 0, percent: null, percentDate: null, ...over,
})
const earned = (rows: ProgressSourceRow[]) => {
  const { qtyByItem, latestPercentByItem } = foldProgressAcrossRevisions(REFS, rows)
  return computeEarnedValue(ITEMS, qtyByItem, latestPercentByItem)
}

describe("earned value -- R-51 SNAPSHOT percentage replaces delta quantity (matches the progress screen)", () => {
  test("R-51: a line with delta qty 20 AND a SNAPSHOT reading of 60% earns 60% of its contract value, not qty x rate", () => {
    const r = earned([row({ qty: 20, percent: 60, percentDate: "2026-07-15", percentBasis: "SNAPSHOT" })])
    expect(r.earnedValue).toBe(600) // old behaviour: 20 x 10 = 200
    expect(r.percentByValue).toBe(60)
  })

  test("a line whose latest percentage is a DELTA row's still earns qty x rate (qty is its reading)", () => {
    const r = earned([row({ qty: 20, percent: 60, percentDate: "2026-07-15", percentBasis: "DELTA" })])
    expect(r.earnedValue).toBe(200)
  })

  test("rows that carry no basis (older callers) behave exactly as before: qty wins", () => {
    const r = earned([row({ qty: 20, percent: 60, percentDate: "2026-07-15" })])
    expect(r.earnedValue).toBe(200)
  })

  test("a percent-only line (qty 0) earns its percentage either way", () => {
    expect(earned([row({ qty: 0, percent: 50, percentDate: "2026-07-15", percentBasis: "SNAPSHOT" })]).earnedValue).toBe(500)
    expect(earned([row({ qty: 0, percent: 50, percentDate: "2026-07-15", percentBasis: "DELTA" })]).earnedValue).toBe(500)
  })
})
