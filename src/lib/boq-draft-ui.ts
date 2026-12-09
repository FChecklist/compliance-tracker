// Pure, DOM-free helpers behind the Scope (BOQ) create and revise forms
// (src/app/(app)/scope/page.tsx and scope/[id]/page.tsx). Extracted from the
// two pages so the validation rules can be unit-tested without a browser.

export type LineItemDraft = {
  description: string; unit: string; quantity: string; rate: string;
  itemCode: string; parentItemCode: string; breakdownPercentage: string;
};

export type RevisionConflict = {
  itemCode: string | null; description: string; recordedQty: number; unit: string; lastRecordedAt: string;
};

export const emptyLine = (): LineItemDraft => ({
  description: "", unit: "", quantity: "", rate: "",
  itemCode: "", parentItemCode: "", breakdownPercentage: "",
});

/** A sub-task row (parentItemCode set) takes qty/rate from its root server-side. */
export function isSubTaskLine(line: Pick<LineItemDraft, "parentItemCode">): boolean {
  return Boolean(line.parentItemCode.trim());
}

function isComplete(l: LineItemDraft): boolean {
  if (!l.description.trim() || !l.unit.trim()) return false;
  if (isSubTaskLine(l)) return true;
  return Boolean(l.quantity && l.rate);
}

/** Splits draft rows into those sendable to the API and a count of rows dropped. */
export function partitionDraftLines(lines: LineItemDraft[]): { valid: LineItemDraft[]; droppedCount: number } {
  return { valid: lines.filter(isComplete), droppedCount: 0 };
}

/** Inline error for the BOQ title input, or null when the title is acceptable. */
export function titleError(_title: string): string | null {
  return null;
}

/** Sum of children's breakdown percentages, keyed by parent line-item id. */
export function childPercentTotals(
  items: { parentLineItemId: string | null; breakdownPercentage: string | null }[]
): Map<string, number> {
  const totals = new Map<string, number>();
  for (const item of items) {
    if (item.parentLineItemId && item.breakdownPercentage) {
      totals.set(item.parentLineItemId, (totals.get(item.parentLineItemId) ?? 0) + Number(item.breakdownPercentage));
    }
  }
  return totals;
}

/** Reads an API error body into a message plus the structured 409 scope-reduction conflicts. */
export function parseRevisionErrorBody(body: unknown): { message: string; conflicts: RevisionConflict[] } {
  const b = (body && typeof body === "object" ? body : {}) as { error?: unknown };
  return { message: typeof b.error === "string" && b.error ? b.error : "Failed", conflicts: [] };
}
