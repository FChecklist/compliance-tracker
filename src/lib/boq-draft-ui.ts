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

function isBlank(l: LineItemDraft): boolean {
  return Object.values(l).every((v) => !v.trim());
}

/**
 * Splits draft rows into those sendable to the API and a count of rows that
 * have content but are incomplete (R-01: these used to be discarded silently).
 * Wholly blank rows are ignored, not counted as dropped.
 */
export function partitionDraftLines(lines: LineItemDraft[]): { valid: LineItemDraft[]; droppedCount: number } {
  const valid = lines.filter(isComplete);
  const droppedCount = lines.filter((l) => !isComplete(l) && !isBlank(l)).length;
  return { valid, droppedCount };
}

export type PreparedLines =
  | { ok: true; lineItems: Record<string, unknown>[] }
  | { ok: false; message: string };

/** Turns draft rows into the API payload, or a user-facing reason it cannot be sent. */
export function prepareLineItems(lines: LineItemDraft[], opts: { allowEmpty?: boolean } = {}): PreparedLines {
  const { valid, droppedCount } = partitionDraftLines(lines);
  if (droppedCount > 0) {
    return {
      ok: false,
      message: `${droppedCount} line item${droppedCount === 1 ? " is" : "s are"} incomplete and would be dropped -- fill in description, unit, quantity and rate (or a parent item code), or remove ${droppedCount === 1 ? "it" : "them"}`,
    };
  }
  if (valid.length === 0 && !opts.allowEmpty) return { ok: false, message: "Add at least one complete line item" };
  return {
    ok: true,
    lineItems: valid.map((l) => ({
      description: l.description, unit: l.unit, quantity: Number(l.quantity), rate: Number(l.rate),
      itemCode: l.itemCode.trim() ? l.itemCode.trim() : undefined,
      parentItemCode: l.parentItemCode.trim() ? l.parentItemCode.trim() : undefined,
      breakdownPercentage: l.breakdownPercentage.trim() ? Number(l.breakdownPercentage) : undefined,
    })),
  };
}

/** Inline error for the BOQ title input, or null when the title is acceptable. */
export function titleError(title: string): string | null {
  return title.trim() ? null : "Title is required";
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
  const b = (body && typeof body === "object" ? body : {}) as { error?: unknown; conflicts?: unknown };
  return {
    message: typeof b.error === "string" && b.error ? b.error : "Failed",
    conflicts: Array.isArray(b.conflicts) ? (b.conflicts as RevisionConflict[]) : [],
  };
}
