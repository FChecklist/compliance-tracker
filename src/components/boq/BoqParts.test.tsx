import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { BoqDraftLineRow, BoqLineItemLabel, BoqRevisionLineRow, BoqTitleField } from "./BoqParts";
import { childPercentTotals, emptyLine, titleError } from "@/lib/boq-draft-ui";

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
