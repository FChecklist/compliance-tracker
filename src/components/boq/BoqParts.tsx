// Presentational pieces of the Scope (BOQ) pages, split out so they can be
// render-tested (react-dom/server) without a browser.
import { Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { currencyLabel, type Currency } from "@/lib/currency-format";
import { isSubTaskLine, type LineItemDraft, type RevisionConflict } from "@/lib/boq-draft-ui";

type RowProps = {
  line: LineItemDraft;
  onChange: (field: keyof LineItemDraft, value: string) => void;
  onRemove: () => void;
  removeDisabled: boolean;
};

export function BoqTitleField({ value, onChange, error }: { value: string; onChange: (v: string) => void; error?: string | null }) {
  return (
    <>
      <Input value={value} onChange={(e) => onChange(e.target.value)} placeholder="Civil Works - Phase 1" aria-invalid={error ? true : undefined} />
      {error && <p role="alert" className="text-xs text-red-600">{error}</p>}
    </>
  );
}

/** Create-form row: all seven fields. */
export function BoqDraftLineRow({ line, onChange, onRemove, removeDisabled }: RowProps) {
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-md border border-ct-border p-2">
      <Input className="min-w-[160px] flex-[2]" placeholder="Description" value={line.description} onChange={(e) => onChange("description", e.target.value)} />
      <Input className="w-20" placeholder="Unit" value={line.unit} onChange={(e) => onChange("unit", e.target.value)} />
      <Input className="w-24" placeholder="Qty" type="number" value={line.quantity} disabled={isSubTaskLine(line)} title={isSubTaskLine(line) ? "Derived from the root item" : undefined} onChange={(e) => onChange("quantity", e.target.value)} />
      <Input className="w-28" placeholder="Rate" type="number" value={line.rate} disabled={isSubTaskLine(line)} title={isSubTaskLine(line) ? "Derived from the root item" : undefined} onChange={(e) => onChange("rate", e.target.value)} />
      <Input className="w-28" placeholder="Item Code" value={line.itemCode} onChange={(e) => onChange("itemCode", e.target.value)} />
      <Input className="w-36" placeholder="Parent Item Code" value={line.parentItemCode} onChange={(e) => onChange("parentItemCode", e.target.value)} />
      <Input className="w-28" placeholder="Breakdown %" type="number" value={line.breakdownPercentage} onChange={(e) => onChange("breakdownPercentage", e.target.value)} />
      <Button className="shrink-0" variant="ghost" size="icon" aria-label="Remove line" onClick={onRemove} disabled={removeDisabled}>
        <Trash2 className="size-4" />
      </Button>
    </div>
  );
}

/** Revision-form row. */
export function BoqRevisionLineRow({ line, onChange, onRemove, removeDisabled }: RowProps) {
  return (
    <div className="grid grid-cols-[minmax(140px,1fr)_70px_80px_90px_100px_120px_90px_28px] gap-2">
      <Input placeholder="Description" value={line.description} onChange={(e) => onChange("description", e.target.value)} />
      <Input placeholder="Unit" value={line.unit} onChange={(e) => onChange("unit", e.target.value)} />
      <Input placeholder="Qty" type="number" value={line.quantity} disabled={isSubTaskLine(line)} title={isSubTaskLine(line) ? "Derived from the root item" : undefined} onChange={(e) => onChange("quantity", e.target.value)} />
      <Input placeholder="Rate" type="number" value={line.rate} disabled={isSubTaskLine(line)} title={isSubTaskLine(line) ? "Derived from the root item" : undefined} onChange={(e) => onChange("rate", e.target.value)} />
      <Input placeholder="Item Code" value={line.itemCode} onChange={(e) => onChange("itemCode", e.target.value)} />
      <Input placeholder="Parent Item Code" value={line.parentItemCode} onChange={(e) => onChange("parentItemCode", e.target.value)} />
      <Input placeholder="Breakdown %" type="number" value={line.breakdownPercentage} onChange={(e) => onChange("breakdownPercentage", e.target.value)} />
      <Button variant="ghost" size="icon" aria-label="Remove line" onClick={onRemove} disabled={removeDisabled}>
        <Trash2 className="size-4" />
      </Button>
    </div>
  );
}

/** The lines that block a revision because progress is already recorded against them. */
export function BoqConflictList({ message, conflicts }: { message: string; conflicts: RevisionConflict[] }) {
  return (
    <div role="alert" className="rounded-lg border border-red-300 bg-red-50 p-3 space-y-2">
      <p className="text-sm font-medium text-red-700">{message}</p>
      {conflicts.length > 0 && (
        <ul className="space-y-1">
          {conflicts.map((c, i) => (
            <li key={`${c.itemCode ?? c.description}-${i}`} className="text-xs text-red-700">
              {c.itemCode ? <span className="font-mono mr-1">{c.itemCode}</span> : null}
              {c.description} -- {c.recordedQty} {c.unit} recorded on site, last on {c.lastRecordedAt}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export type LineItemView = {
  id: string; itemCode: string | null; description: string;
  parentLineItemId: string | null; breakdownPercentage: string | null;
};

/** Description cell of the line-items table. */
export function BoqLineItemLabel({ item, childTotals }: { item: LineItemView; childTotals: Map<string, number> }) {
  return (
    <>
      {item.description}
      {item.itemCode && <span className="ml-2 font-mono text-[10px] text-ct-muted">{item.itemCode}</span>}
      {item.parentLineItemId && item.breakdownPercentage && (
        <span className="ml-2 text-[10px] text-ct-muted">{item.breakdownPercentage}% of parent</span>
      )}
      {childTotals.has(item.id) && (
        <span className="ml-2 text-[10px] text-ct-muted">(children: {childTotals.get(item.id)}%)</span>
      )}
    </>
  );
}

export type ComparisonRow = { id: string; description: string; quantity: string; unit: string; rate: string };
export type ComparisonData = {
  added: ComparisonRow[]; removed: ComparisonRow[];
  changed: { key: string; previous: ComparisonRow; current: ComparisonRow; quantityChange: number; rateChange: number; breakdownPercentageChange: number; netVariation: number }[];
  warnings: string[];
  totalVariation: number;
};

/** Body of the compare dialog. */
export function BoqComparisonView({ comparison, currencies }: { comparison: ComparisonData; currencies: Currency[] }) {
  const cur = currencyLabel(undefined, currencies);
  return (
    <div className="space-y-4 max-h-[60vh] overflow-y-auto pr-1">
      {comparison.warnings.length > 0 && (
        <div className="rounded-lg border border-ct-saffron/40 bg-ct-saffron/10 p-3 space-y-1">
          {comparison.warnings.map((w, i) => <p key={i} className="text-xs text-ct-saffron-text">{w}</p>)}
        </div>
      )}
      <p className="text-sm font-semibold text-ct-navy">
        Total variation: {comparison.totalVariation >= 0 ? "+" : "-"}{cur}{Math.abs(comparison.totalVariation).toLocaleString()}
      </p>
      {comparison.added.length > 0 && (
        <div>
          <p className="text-xs font-semibold text-ct-muted uppercase mb-1.5">Added ({comparison.added.length})</p>
          <div className="space-y-1">
            {comparison.added.map((i) => <p key={i.id} className="text-sm text-ct-navy">{i.description} -- {i.quantity} {i.unit} @ {cur}{Number(i.rate).toLocaleString()}</p>)}
          </div>
        </div>
      )}
      {comparison.removed.length > 0 && (
        <div>
          <p className="text-xs font-semibold text-ct-muted uppercase mb-1.5">Removed ({comparison.removed.length})</p>
          <div className="space-y-1">
            {comparison.removed.map((i) => <p key={i.id} className="text-sm text-ct-muted line-through">{i.description}</p>)}
          </div>
        </div>
      )}
      {comparison.changed.length > 0 && (
        <div>
          <p className="text-xs font-semibold text-ct-muted uppercase mb-1.5">Changed ({comparison.changed.length})</p>
          <div className="space-y-2">
            {comparison.changed.map((c) => (
              <div key={c.key} className="text-sm">
                <p className="text-ct-navy font-medium">{c.current.description}</p>
                <p className="text-xs text-ct-muted">
                  Qty {c.previous.quantity} &rarr; {c.current.quantity} ({c.quantityChange >= 0 ? "+" : ""}{c.quantityChange}), Rate {c.previous.rate} &rarr; {c.current.rate}, Breakdown {c.breakdownPercentageChange >= 0 ? "+" : ""}{c.breakdownPercentageChange}%, Net {c.netVariation >= 0 ? "+" : ""}{cur}{c.netVariation.toLocaleString()}
                </p>
              </div>
            ))}
          </div>
        </div>
      )}
      {comparison.added.length === 0 && comparison.removed.length === 0 && comparison.changed.length === 0 && (
        <p className="text-sm text-ct-muted">No differences from the previous revision.</p>
      )}
    </div>
  );
}
