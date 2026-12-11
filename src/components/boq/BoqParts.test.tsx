import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { BoqComparisonView, BoqConflictList, BoqDraftLineRow, BoqLineItemLabel, BoqRevisionLineRow, BoqTitleField } from "./BoqParts";
import { childPercentTotals, emptyLine, parseRevisionErrorBody, titleError } from "@/lib/boq-draft-ui";

const html = (el: React.ReactElement) => renderToStaticMarkup(el);

describe("BoqTitleField (R-04)", () => {
  test("shows an inline error and marks the input invalid when the title is empty", () => {
    const out = html(<BoqTitleField value="" onChange={() => {}} error={titleError("")} />);
    expect(out).toContain('aria-invalid="true"');
    expect(out).toContain("Title is required");
  });
  test("no error markup for a valid title", () => {
    const out = html(<BoqTitleField value="Civil" onChange={() => {}} error={titleError("Civil")} />);
    expect(out).not.toContain('aria-invalid="true"');
    expect(out).not.toContain("Title is required");
  });
});

// ---- R-20 / R-24 (form half): revision grid exposes the hierarchy fields ----
describe("revision row shows editable Item Code, Parent Item Code and Breakdown % (R-20, R-24)", () => {
  const line = { ...emptyLine(), description: "Sub", unit: "m", itemCode: "A1", parentItemCode: "A", breakdownPercentage: "40" };
  for (const [placeholder, value] of [["Item Code", "A1"], ["Parent Item Code", "A"], ["Breakdown %", "40"]] as const) {
    test(`${placeholder} input is present, prefilled and editable`, () => {
      const out = html(<BoqRevisionLineRow line={line} {...rowProps} />);
      const tag = inputTag(out, placeholder);
      expect(tag).toContain(`value="${value}"`);
      expect(tag).not.toContain(`disabled=""`);
    });
  }
});

// ---- R-21 / R-24 (compare half): comparison dialog body ----
const cRow = (over: Record<string, string> = {}) => ({ id: "x", description: "Blockwork", quantity: "10", unit: "m2", rate: "100", ...over });
const comparison = (over: Record<string, unknown> = {}) => ({
  added: [], removed: [], warnings: [], totalVariation: 4321,
  changed: [{ key: "A1", previous: cRow({ quantity: "10" }), current: cRow({ quantity: "12" }), quantityChange: 2, rateChange: 0, breakdownPercentageChange: 15, netVariation: 200 }],
  ...over,
}) as unknown as Parameters<typeof BoqComparisonView>[0]["comparison"];

describe("BoqComparisonView (R-21, R-24)", () => {
  test("R-21: renders the whole-revision total variation", () => {
    const out = html(<BoqComparisonView comparison={comparison()} currencies={[]} />);
    expect(out).toContain("Total variation");
    expect(out).toContain("4,321");
  });
  test("R-21: a negative total variation is shown with its sign", () => {
    const out = html(<BoqComparisonView comparison={comparison({ totalVariation: -750 })} currencies={[]} />);
    expect(out).toContain("-750");
  });
  test("R-24: renders breakdownPercentageChange on a changed line", () => {
    const out = html(<BoqComparisonView comparison={comparison()} currencies={[]} />);
    expect(out).toContain("Breakdown");
    expect(out).toContain("+15");
  });
});

// ---- R-23: scope-reduction 409 conflicts reach the UI ----
describe("scope-reduction conflicts display (R-23)", () => {
  const body = {
    error: "Revision would remove completed work",
    conflicts: [{ itemCode: "A1", description: "Blockwork", recordedQty: 40, unit: "m2", lastRecordedAt: "2026-12-01" }],
  };
  test("parseRevisionErrorBody returns the conflicts from the 409 body", () => {
    const parsed = parseRevisionErrorBody(body);
    expect(parsed.message).toBe(body.error);
    expect(parsed.conflicts).toEqual(body.conflicts);
  });
  test("parseRevisionErrorBody tolerates a body with no conflicts", () => {
    expect(parseRevisionErrorBody({ error: "x" }).conflicts).toEqual([]);
    expect(parseRevisionErrorBody(null).conflicts).toEqual([]);
  });
  test("BoqConflictList renders each violating line with its recorded quantity", () => {
    const out = html(<BoqConflictList message={body.error} conflicts={body.conflicts} />);
    expect(out).toContain("Blockwork");
    expect(out).toContain("A1");
    expect(out).toContain("40");
    expect(out).toContain("m2");
    expect(out).toContain(body.error);
  });
});

// ---- R-15: child-percentage total also renders for a sub-task that has children ----
describe("child percentage total (R-15)", () => {
  const items = [
    { id: "root", itemCode: "A", description: "Root", parentLineItemId: null, breakdownPercentage: null },
    { id: "mid", itemCode: "A1", description: "Mid", parentLineItemId: "root", breakdownPercentage: "100" },
    { id: "leaf1", itemCode: "A1a", description: "Leaf1", parentLineItemId: "mid", breakdownPercentage: "40" },
    { id: "leaf2", itemCode: "A1b", description: "Leaf2", parentLineItemId: "mid", breakdownPercentage: "35" },
  ];
  const totals = childPercentTotals(items);

  test("a top-level parent shows its children total", () => {
    expect(html(<BoqLineItemLabel item={items[0]} childTotals={totals} />)).toContain("children: 100%");
  });
  test("a sub-task with children of its own shows its children total", () => {
    const out = html(<BoqLineItemLabel item={items[1]} childTotals={totals} />);
    expect(out).toContain("children: 75%");
    expect(out).toContain("100% of parent");
  });
  test("a leaf shows no children total", () => {
    expect(html(<BoqLineItemLabel item={items[2]} childTotals={totals} />)).not.toContain("children:");
  });
});

// ---- R-13: Qty / Rate are server-derived on sub-task rows ----
const inputTag = (out: string, placeholder: string): string => {
  const m = out.match(new RegExp(`<input[^>]*placeholder="${placeholder}"[^>]*>`));
  if (!m) throw new Error(`no input with placeholder ${placeholder}`);
  return m[0];
};
const rowProps = { onChange: () => {}, onRemove: () => {}, removeDisabled: false };

describe("sub-task rows lock Qty and Rate (R-13)", () => {
  const sub = { ...emptyLine(), description: "Sub", unit: "m", parentItemCode: "A1", quantity: "5", rate: "9" };
  const root = { ...emptyLine(), description: "Root", unit: "m", quantity: "5", rate: "9" };

  for (const [name, Row] of [["create row", BoqDraftLineRow], ["revision row", BoqRevisionLineRow]] as const) {
    test(`${name}: Qty and Rate are disabled when parentItemCode is set`, () => {
      const out = html(<Row line={sub} {...rowProps} />);
      expect(inputTag(out, "Qty")).toContain(`disabled=""`);
      expect(inputTag(out, "Rate")).toContain(`disabled=""`);
    });
    test(`${name}: Qty and Rate stay editable on a root row`, () => {
      const out = html(<Row line={root} {...rowProps} />);
      expect(inputTag(out, "Qty")).not.toContain(`disabled=""`);
      expect(inputTag(out, "Rate")).not.toContain(`disabled=""`);
    });
  }
});
