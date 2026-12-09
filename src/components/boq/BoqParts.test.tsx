import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { BoqTitleField } from "./BoqParts";
import { titleError } from "@/lib/boq-draft-ui";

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
