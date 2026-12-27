// Interim/RA billing + retention (Owner directive, PROJEXA_ERP_END_TO_END_
// REQUIREMENT_ANALYSIS_GAP_FILL_AND_IMPLEMENTATION, 2026-07-27): tests the
// pure helpers extracted from construction-valuation-service.ts --
// computeInterimBillLines and applyRetention -- without touching
// withTenantContext/a live DB, matching this repo's established
// .test.ts convention.
/// <reference types="bun-types" />
import { describe, expect, mock, test } from "bun:test"
import { computeInterimBillLines, computeMeasuredLineCumulatives, applyRetention, buildInterimBillInvoiceItems, type BillableLineItem, type InterimBillLine } from "./construction-valuation-service"

describe("applyRetention", () => {
  test("10% retention on a 5000 gross bill", () => {
    expect(applyRetention(5000, 10)).toEqual({ retentionAmount: 500, netPayable: 4500 })
  })

  test("0% retention -- net payable equals gross exactly", () => {
    expect(applyRetention(1234.56, 0)).toEqual({ retentionAmount: 0, netPayable: 1234.56 })
  })

  test("rounds to 2 decimal places", () => {
    expect(applyRetention(100, 33.333)).toEqual({ retentionAmount: 33.33, netPayable: 66.67 })
  })
})

describe("computeInterimBillLines -- first bill on a BoQ (no previous billing)", () => {
  const lineItems: BillableLineItem[] = [
    { id: "li-1", amount: 5000, activityId: "act-1", description: "Excavation" },
    { id: "li-2", amount: 2000, activityId: "act-2", description: "Sub A" },
  ]

  test("cumulativeAmount = lineItem.amount * percentComplete / 100; currentBillAmount = cumulativeAmount when nothing was billed before", () => {
    const percentByActivity = new Map([["act-1", 40], ["act-2", 100]])
    const lines = computeInterimBillLines(lineItems, percentByActivity, new Map())

    expect(lines).toHaveLength(2)
    expect(lines[0]).toMatchObject({ boqLineItemId: "li-1", cumulativePercentComplete: 40, cumulativeAmount: 2000, previousBilledAmount: 0, currentBillAmount: 2000 })
    expect(lines[1]).toMatchObject({ boqLineItemId: "li-2", cumulativePercentComplete: 100, cumulativeAmount: 2000, previousBilledAmount: 0, currentBillAmount: 2000 })
  })

  test("a line item with no activityId is skipped -- nothing to track progress against", () => {
    const untracked: BillableLineItem = { id: "li-3", amount: 1000, activityId: null, description: "Untracked" }
    const lines = computeInterimBillLines([...lineItems, untracked], new Map([["act-1", 50], ["act-2", 50]]), new Map())
    expect(lines.find((l) => l.boqLineItemId === "li-3")).toBeUndefined()
  })

  test("a line item whose activity has no progress entry yet is skipped", () => {
    const lines = computeInterimBillLines(lineItems, new Map([["act-1", 40]]), new Map())
    expect(lines).toHaveLength(1)
    expect(lines[0].boqLineItemId).toBe("li-1")
  })
})

describe("computeInterimBillLines -- a SECOND interim bill only claims the increment", () => {
  test("30% already billed (1500 of 5000 amount), now at 80% complete -- this bill only claims the delta (2500)", () => {
    const lineItems: BillableLineItem[] = [{ id: "li-1", amount: 5000, activityId: "act-1", description: "Excavation" }]
    const percentByActivity = new Map([["act-1", 80]]) // cumulative 4000
    const previousBilled = new Map([["li-1", 1500]]) // billed on an earlier interim bill (at 30%)

    const [line] = computeInterimBillLines(lineItems, percentByActivity, previousBilled)
    expect(line.cumulativeAmount).toBe(4000)
    expect(line.previousBilledAmount).toBe(1500)
    expect(line.currentBillAmount).toBe(2500)
  })

  test("percentComplete didn't move since the last bill -- currentBillAmount is 0, never negative", () => {
    const lineItems: BillableLineItem[] = [{ id: "li-1", amount: 5000, activityId: "act-1", description: "Excavation" }]
    const percentByActivity = new Map([["act-1", 40]]) // cumulative 2000, exactly what was already billed
    const previousBilled = new Map([["li-1", 2000]])

    const [line] = computeInterimBillLines(lineItems, percentByActivity, previousBilled)
    expect(line.currentBillAmount).toBe(0)
  })

  test("a data correction that LOWERS percentComplete below what was already billed floors currentBillAmount at 0, never goes negative", () => {
    const lineItems: BillableLineItem[] = [{ id: "li-1", amount: 5000, activityId: "act-1", description: "Excavation" }]
    const percentByActivity = new Map([["act-1", 20]]) // cumulative 1000, LESS than the 2000 already billed
    const previousBilled = new Map([["li-1", 2000]])

    const [line] = computeInterimBillLines(lineItems, percentByActivity, previousBilled)
    expect(line.currentBillAmount).toBe(0)
  })
})

describe("end-to-end interim bill math: bill lines -> gross -> retention -> net payable", () => {
  test("two billable line items + 10% retention", () => {
    const lineItems: BillableLineItem[] = [
      { id: "li-1", amount: 5000, activityId: "act-1", description: "Excavation" },
      { id: "li-2", amount: 3000, activityId: "act-2", description: "Foundation" },
    ]
    const lines = computeInterimBillLines(lineItems, new Map([["act-1", 40], ["act-2", 50]]), new Map())
    const gross = lines.reduce((sum, l) => sum + l.currentBillAmount, 0)
    expect(gross).toBe(3500) // 2000 + 1500

    const { retentionAmount, netPayable } = applyRetention(gross, 10)
    expect(retentionAmount).toBe(350)
    expect(netPayable).toBe(3150)
  })
})

// PR #596 audit fix (zero-tax interim bills, 2026-07-27): generateInterimBill
// used to build invoice items with no taxTemplateId and a final negative
// "Retention held" line, so every interim/RA bill posted with $0 GST and
// (once tax was wired in) retention would additionally shrink the taxable
// base. buildInterimBillInvoiceItems is the pure line-item builder that
// replaces that logic -- tested directly here, matching this file's existing
// pure-function convention.
describe("buildInterimBillInvoiceItems -- retention is a holdback, never a taxable-value-reducing invoice line", () => {
  const billableLines: InterimBillLine[] = [
    { boqLineItemId: "li-1", description: "Excavation", cumulativePercentComplete: 40, cumulativeAmount: 2000, previousBilledAmount: 0, currentBillAmount: 2000 },
    { boqLineItemId: "li-2", description: "Foundation", cumulativePercentComplete: 50, cumulativeAmount: 1500, previousBilledAmount: 0, currentBillAmount: 1500 },
  ]

  test("every billable line becomes an invoice item at its full currentBillAmount, carrying the real tax template -- no extra retention line", () => {
    const items = buildInterimBillInvoiceItems(billableLines, "tax-template-gst-18")

    expect(items).toHaveLength(billableLines.length) // no negative "Retention held" line appended
    expect(items.every((i) => i.taxTemplateId === "tax-template-gst-18")).toBe(true) // real tax, not the zero-tax default
    expect(items.every((i) => i.rate > 0)).toBe(true) // never a negative-rate line
    expect(items.reduce((sum, i) => sum + i.rate, 0)).toBe(3500) // full gross (2000 + 1500), unreduced by retention
  })
})

// R-95 (2026-10-22): Invoice on an approved claim refused "No new progress to
// bill" although progress was logged on the claim's BOQ line. Work Progress
// writes boq_line_item_id (activity_id is a placeholder), and the bill only
// ever looked progress up by activity_id on lines that carry one.
describe("R-95 line-level progress is billable (same rule as earned value)", () => {
  const line = { id: "li-1", parentLineItemId: null, rate: 100, amount: 1000, breakdownPercentage: null }
  const bl: BillableLineItem = { id: "li-1", amount: 1000, activityId: null, description: "Gypsum" }

  test("percent-only progress on a line with NO activityId is billed (this returned [] before the fix)", () => {
    const measured = computeMeasuredLineCumulatives([line], new Map(), new Map([["li-1", 40]]))
    const [l] = computeInterimBillLines([bl], new Map(), new Map(), measured)
    expect(l.currentBillAmount).toBe(400)
    expect(l.cumulativePercentComplete).toBe(40)
  })

  test("measured DELTA quantity wins over percent (qty x rate)", () => {
    const measured = computeMeasuredLineCumulatives([line], new Map([["li-1", 3]]), new Map([["li-1", 90]]))
    expect(measured.get("li-1")?.cumulativeAmount).toBe(300)
  })

  test("only the increment over earlier bills is billed; nothing new gives 0", () => {
    const measured = computeMeasuredLineCumulatives([line], new Map(), new Map([["li-1", 40]]))
    expect(computeInterimBillLines([bl], new Map(), new Map([["li-1", 400]]), measured)[0].currentBillAmount).toBe(0)
    expect(computeInterimBillLines([bl], new Map(), new Map([["li-1", 100]]), measured)[0].currentBillAmount).toBe(300)
  })

  test("a weighted child is valued off its root: rootRate x breakdown %", () => {
    const root = { id: "r", parentLineItemId: null, rate: 200, amount: 2000, breakdownPercentage: null }
    const child = { id: "c", parentLineItemId: "r", rate: 0, amount: 800, breakdownPercentage: 40 }
    const m = computeMeasuredLineCumulatives([root, child], new Map([["c", 5]]), new Map())
    expect(m.get("c")?.cumulativeAmount).toBe(400) // 5 x (200 x 40%)
  })

  test("without line-level progress the activity path is unchanged", () => {
    const withAct: BillableLineItem = { id: "li-1", amount: 1000, activityId: "a", description: "x" }
    expect(computeInterimBillLines([withAct], new Map([["a", 50]]), new Map(), new Map())[0].currentBillAmount).toBe(500)
  })
})

// AUD-CTK-02: a second "invoice this claim" request must not raise a second bill.
describe("generateInterimBill: claim re-check inside the billing transaction", () => {
  test("takes the project lock first, then refuses a claim that is no longer client_approved, writing nothing", async () => {
    const realTenantScoped = { ...(await import("@/lib/db/tenant-scoped")) }
    const calls: string[] = []
    const fakeDb = {
      execute: async () => { calls.push("lock"); return [] },
      select: () => ({ from: () => ({ where: () => ({ for: async (mode: string) => { calls.push(`claim:${mode}`); return [{ status: "invoiced" }] } }) }) }),
      insert: () => { throw new Error("must not write") },
      update: () => { throw new Error("must not write") },
    }
    await mock.module("@/lib/db/tenant-scoped", () => ({ ...realTenantScoped, withTenantContext: async (_ctx: unknown, fn: (db: unknown) => Promise<unknown>) => fn(fakeDb) }))
    try {
      const { generateInterimBill } = await import("./construction-valuation-service")
      await expect(generateInterimBill(
        { orgId: "org1", userId: "u1", dbUser: null },
        { projectId: "p1", boqId: "b1", customerId: "c1", billDate: "2026-08-01", retentionPercent: 5, taxTemplateId: "t1" },
        "claim1"
      )).rejects.toThrow("Only a 'client_approved' claim can be invoiced")
      expect(calls).toEqual(["lock", "claim:update"])
    } finally {
      await mock.module("@/lib/db/tenant-scoped", () => realTenantScoped)
    }
  })
})
