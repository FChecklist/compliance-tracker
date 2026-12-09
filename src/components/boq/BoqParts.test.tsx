import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { BoqDraftLineRow, BoqRevisionLineRow, BoqTitleField } from "./BoqParts";
import { emptyLine, titleError } from "@/lib/boq-draft-ui";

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
