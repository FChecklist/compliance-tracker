import { describe, expect, test } from "bun:test";
import { emptyLine, partitionDraftLines, prepareLineItems, titleError, childPercentTotals, parseRevisionErrorBody, type LineItemDraft } from "./boq-draft-ui";

const line = (over: Partial<LineItemDraft>): LineItemDraft => ({ ...emptyLine(), ...over });

describe("partitionDraftLines (R-01)", () => {
  test("rows missing qty/rate are reported as dropped, not silently discarded", () => {
    const { valid, droppedCount } = partitionDraftLines([
      line({ description: "Good", unit: "m", quantity: "1", rate: "2" }),
      line({ description: "No rate", unit: "m", quantity: "1" }),
      line({ description: "", unit: "m", quantity: "1", rate: "2" }),
    ]);
    expect(valid).toHaveLength(1);
    expect(droppedCount).toBe(2);
  });

  test("wholly blank rows are not counted as dropped", () => {
    const { valid, droppedCount } = partitionDraftLines([emptyLine(), line({ description: "A", unit: "m", quantity: "1", rate: "2" })]);
    expect(valid).toHaveLength(1);
    expect(droppedCount).toBe(0);
  });

  test("sub-task rows need no qty/rate", () => {
    const { valid, droppedCount } = partitionDraftLines([line({ description: "Sub", unit: "m", parentItemCode: "A1" })]);
    expect(valid).toHaveLength(1);
    expect(droppedCount).toBe(0);
  });
});

describe("prepareLineItems blocks on dropped rows (R-01)", () => {
  test("names how many incomplete lines were dropped instead of sending a silently shortened BOQ", () => {
    const r = prepareLineItems([
      line({ description: "Good", unit: "m", quantity: "1", rate: "2" }),
      line({ description: "Half", unit: "m" }),
      line({ description: "Half2" }),
    ]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toContain("2 line items");
  });
});

describe("prepareLineItems with no lines (R-03)", () => {
  test("create accepts an empty lineItems array, matching the server", () => {
    const r = prepareLineItems([emptyLine()], { allowEmpty: true });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.lineItems).toEqual([]);
  });
  test("revision (no allowEmpty) still requires a line", () => {
    expect(prepareLineItems([emptyLine()]).ok).toBe(false);
  });
});

describe("titleError (R-04)", () => {
  test("empty or whitespace title yields an inline error", () => {
    expect(titleError("")).toBeTruthy();
    expect(titleError("   ")).toBeTruthy();
  });
  test("a real title yields no error", () => {
    expect(titleError("Civil Works")).toBeNull();
  });
});
