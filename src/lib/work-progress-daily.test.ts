/// <reference types="bun-types" />
// Phase 2 group 2, R-48: the daily progress view. The page itself is a React
// client component and cannot be unit-tested without a browser; the logic it
// renders (which rows, which labels, what the API URL is) lives in this pure
// helper and is tested here.
import { describe, expect, test } from "bun:test"
import { buildDailyRows, dailyReportUrl } from "./work-progress-daily"

describe("work-progress-daily (R-48)", () => {
  test("dailyReportUrl targets /api/construction/progress/daily with an encoded projectId and date", () => {
    expect(dailyReportUrl("p 1", "2026-07-15")).toBe("/api/construction/progress/daily?projectId=p%201&date=2026-07-15")
  })

  test("buildDailyRows lists each of the day's entries with activity name, quantity and percentage", () => {
    const rows = buildDailyRows(
      [
        { id: "e1", activityId: "a1", quantityDone: "12.5", percentComplete: 40, remarks: "slab" },
        { id: "e2", activityId: "a2", quantityDone: "0", percentComplete: 75, remarks: null },
      ],
      [{ id: "a1", name: "Column casting", unit: "cum" }, { id: "a2", name: "Plaster", unit: null }]
    )
    expect(rows).toEqual([
      { id: "e1", activity: "Column casting", quantity: "12.5 cum", percent: "40%", remarks: "slab" },
      { id: "e2", activity: "Plaster", quantity: "0", percent: "75%", remarks: "" },
    ])
  })

  test("an entry whose activity is unknown falls back to the activity id, never blank", () => {
    const rows = buildDailyRows([{ id: "e1", activityId: "zz", quantityDone: "1", percentComplete: 5, remarks: null }], [])
    expect(rows[0].activity).toBe("zz")
  })

  test("a missing/empty entries list gives no rows (not a crash)", () => {
    expect(buildDailyRows(undefined, [])).toEqual([])
  })
})
