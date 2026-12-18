// Wave 115 (PROJEXA foundation) service layer -- Scope of Work / Bill of
// Quantities. Revisions form a chain via parentBoqId; comparing two
// revisions is computed here at read time (diff by itemCode, falling back
// to description) rather than stored, matching this codebase's preference
// for live aggregation over denormalized diff tables.
//
// Wave 127 (task-20260727-190032, scope-of-works revision/variation
// tracking -- real Owner directive): the original "warn if scope already
// executed" check only ever produced a soft warning string in compareBoq()'s
// response -- createBoqRevision() itself never looked at it, so a negative
// variation on already-completed work was applied silently unless a caller
// happened to also call GET .../compare afterwards. findScopeReductionViolations()
// below is now enforced as a hard block inside createBoqRevision() (a real
// 409 ServiceError), with an explicit allowScopeReductionOverride escape
// hatch for the case where the Owner/PM genuinely wants to descope executed
// work. compareBoq() reuses the same pure helper so its warnings and the
// creation-time block can never drift out of sync with each other.
import {
  constructionBoqs, constructionBoqLineItems, constructionWorkProgressEntries, projects, constructionChangeOrders,
} from "@/lib/db"
import { withTenantContext, type TenantDb } from "@/lib/db/tenant-scoped"
import { and, eq, inArray, isNull, or, sql, type SQL } from "drizzle-orm"
import { ServiceError } from "./compliance-service"
import { lockCreateDedupeKey, createdWithinDedupeWindow } from "./create-dedupe"
import { isSelfApproval } from "./approval-workflow-service"
// R67 F-27 (R-243): a BOQ write moves contract value, earned value and
// "% Complete by BOQ Value" on the project dashboard, which now holds a 60 s
// cache. ONE helper, in a dependency-free module -- see its own header for why
// it does not live in construction-dashboard-service.ts.
import { bustProjectDashboardCache } from "./project-dashboard-cache"
// R85 Addendum 3 v4 Phase 2/D91: THE ONE PRODUCER for every project/contract/
// variance figure on a BOQ line (see that file's own SINGLE PRODUCER RULE
// header) -- built and tested since Phase 2 but never actually called by any
// route until now (X-27 gap, closed here). Wired into withComputedRate() so
// every existing caller of it (getBoq/getBoqRow/listBoqs) gets the dual view
// with no separate call to remember, plus the two whole-BOQ summaries
// (rollUpRootLines/computeCostCoverage) attached alongside each BOQ header.
// Redaction for roles without cost visibility is unchanged and already
// handles these exact field names -- see cost-visibility-service.ts's
// PROJECT_SIDE_COST_FIELDS, which was written in anticipation of this wiring.
import { computeBoqLineMoneyView, rollUpRootLines, computeCostCoverage, validateBoqCellEdit } from "./boq-dual-view-service"
// R85 Addendum 3 v4, Phase 2 (gate 2-02): "confirmation" locking the
// contract side is Phase 3/E2's own event (at least one boq_baseline row) --
// reusing its *WithDb reader rather than re-deriving "is this BOQ confirmed"
// a second way keeps this file from becoming a second, drifting definition
// of what confirmation means (the same X-27 single-producer discipline this
// file already applies to the money math itself).
import { listBaselineVersionsWithDb, latestBaselineWithFigures } from "./boq-baseline-service"
// PROJEXA-BUILD-001 U-27: the pure half of the (boq_id, id) keyset pagination below (flag, cursor codec, page size,
// revision chain). See that file's header for why it is a separate module with no imports.
import {
  decodeBoqLineCursor,
  encodeBoqLineCursor,
  parseBoqLinePageLimit,
  resolveRevisionChain,
  BOQ_LINE_PAGE_MAX_LIMIT,
  type BoqLineCursor,
} from "@/lib/boq-line-keyset"
export { ServiceError }

export type BoqContext = { orgId: string; userId: string }

export type BoqLineItemInput = {
  activityId?: string
  itemCode?: string
  // Hierarchical BoQ breakdown (Owner directive, PROJEXA_ERP_END_TO_END_
  // REQUIREMENT_ANALYSIS_GAP_FILL_AND_IMPLEMENTATION, 2026-07-27): when set,
  // must reference another item's itemCode within this SAME submission
  // (createBoq/createBoqRevision insert all lineItems together, so parents
  // are always resolvable within one call -- no cross-BoQ parent refs).
  // breakdownPercentage is required whenever parentItemCode is set.
  parentItemCode?: string
  breakdownPercentage?: number
  description: string
  unit: string
  // R45 seq 7 / E-127 (canonical child-rate rule -- see
  // deriveLineItemQuantityAndRate's doc comment): authoritative ONLY when
  // parentItemCode is unset. When parentItemCode IS set, whatever is passed
  // here is ignored and overwritten at write time with the root-derived
  // value (QTY_child = QTY_root, RATE_child = RATE_root x breakdown%/100) --
  // caller may submit 0, a stale value, or leave the UI field blank for a
  // child row without affecting the stored result.
  quantity: number
  rate: number
  // Wave 125 (rate analysis / cost buildup): all optional. When supplied,
  // `rate` above is still the authoritative stored/quoted rate -- these
  // are the cost components that justified it, surfaced separately via
  // computedRate() rather than silently overwriting a caller-supplied rate.
  materialCost?: number
  labourCost?: number
  equipmentCost?: number
  overheadPercent?: number
  profitPercent?: number
  // R67 lane I (WS-I item I-03): the material/manpower split of THIS LINE's
  // budget, in currency, for the whole line. Distinct from materialCost/
  // labourCost above, which are Wave 125's per-UNIT rate-analysis inputs --
  // see the schema.ts comment on these two columns for why they are not the
  // same field wearing two hats. Optional: an unsplit line is legitimate.
  materialAmount?: number
  manpowerAmount?: number
  // R67 lane I (WS-I item I-05, R-177): the line's work category (Civil,
  // Gypsum, ...). Free text matched against the org's editable category list
  // (constructionBoqCategories) -- a value not on that list is still accepted
  // and stored, because the BOQ importer maps whatever the customer's own
  // spreadsheet says. A blank/absent category is legal and renders a
  // "no category" chip rather than blocking Save.
  category?: string
  // R85 Addendum 3 v4 Phase 1 added these 4 columns to the table
  // (drizzle/0593) and Phase 2 wired them into every READ path
  // (withComputedRate -> computeBoqLineMoneyView, X-27 single producer) --
  // but until Phase 7 (Excel round trip), NOTHING in this codebase ever
  // WROTE them: a `git grep -n "qtyProject:"` across all of src/ before this
  // change found zero insert/update call sites, only type declarations and
  // test fixtures. Added here, optional, so every existing caller
  // (createBoq/createBoqRevision from a plain lineItems array, the Excel/CSV
  // importer, every existing test) that never sets these keeps getting
  // exactly today's behaviour (NULL, i.e. NOT_SET) -- only a caller that
  // explicitly passes one now has a way to.
  qtyProject?: number
  rateProject?: number
  qtyContract?: number
  rateContract?: number
}

export type BoqInput = {
  projectId: string
  title: string
  lineItems: BoqLineItemInput[]
}

/**
 * Walks a parentItemCode chain up to its ROOT ancestor (the item with no
 * parentItemCode of its own) -- shared by deriveLineItemQuantityAndRate and
 * (through it) computeHierarchicalAmount below, so the two can never
 * disagree about which row "root" means. Not necessarily the immediate
 * parent -- a 3-level BoQ (Main -> Sub -> Sub-sub) still resolves off the
 * same top-level row.
 */
function resolveRootAncestor(item: BoqLineItemInput, byItemCode: Map<string, BoqLineItemInput>): BoqLineItemInput {
  const seen = new Set<string>()
  let current = item
  while (current.parentItemCode) {
    if (current.itemCode) {
      if (seen.has(current.itemCode)) throw new ServiceError(`Circular parentItemCode reference detected at "${current.itemCode}"`, 400)
      seen.add(current.itemCode)
    }
    const parent = byItemCode.get(current.parentItemCode)
    if (!parent) throw new ServiceError(`parentItemCode "${current.parentItemCode}" does not match any itemCode in this submission`, 400)
    current = parent
  }
  return current
}

/**
 * *** CANONICAL CHILD-RATE RULE -- settled R45 seq 7 / E-127. Do not
 * reintroduce a second convention here. ***
 *
 * A child (sub-task) BoQ line item's OWN quantity/rate are NOT independently
 * entered data -- they are DERIVED from the ROOT ancestor of the
 * parentItemCode chain. This is the real, confirmed customer spec
 * (platform.sumeet_spec row BOQ-10, "Sample Scope with Sub Task.xlsx",
 * CONFIRMED). NOTE: an earlier version of this comment claimed this was
 * verified against "477/477 real child rows -- 100% match, 0 exceptions" --
 * that was FALSE (an adversarial verify pass 2026-08-24 caught it; see
 * construction-reports-service.ts's earnedValueReport() header comment for
 * the real, re-verified numbers and the resulting backfill). The formula
 * below is the correct rule regardless of that false historical-verification
 * claim -- it is the real customer spec and is enforced at write time here:
 *   F1  AMOUNT_root  = QTY_root  x RATE_root                  (independently entered)
 *   F2  RATE_child   = RATE_root x (breakdownPercentage / 100)
 *   F3  QTY_child    = QTY_root                                (identical, always)
 *   F4  AMOUNT_child = QTY_child x RATE_child = AMOUNT_root x (breakdownPercentage/100)
 * A root-level item (no parentItemCode) keeps its own quantity/rate exactly
 * as entered (F1) -- this function is a no-op for it.
 *
 * Before this fix, insertLineItems() stored whatever quantity/rate a caller
 * submitted for a child row VERBATIM and un-enforced -- `amount` was still
 * always computed correctly via root roll-up (computeHierarchicalAmount
 * below), but the child's own stored rate/quantity COLUMNS could silently
 * drift from F2/F3 whenever a caller (a manual API call, or a revision
 * edited through scope/[id]/page.tsx, neither of which required the child's
 * quantity/rate fields to be filled in consistently) supplied something
 * else -- including 0, or nothing at all.
 *
 * That drift is exactly what let a SECOND, contradictory convention grow
 * elsewhere: work-progress-report-pdf.ts's computeRows() reads a line's own
 * `rate` column directly (qty x rate, no reference to breakdownPercentage or
 * the parent) to price progress recorded against that specific line via
 * boq_line_item_id -- correct IF F2 holds, silently wrong (undercounting,
 * often to $0) whenever it doesn't. Deriving -- and overwriting whatever was
 * submitted -- here, at the one real write path (insertLineItems), makes F2/
 * F3 a real invariant instead of an accident of import data, so every
 * current and future reader of this column (not just the one that happened
 * to get audited for R45 seq 7) sees a value that's actually correct.
 */
export function deriveLineItemQuantityAndRate(item: BoqLineItemInput, byItemCode: Map<string, BoqLineItemInput>): { quantity: number; rate: number } {
  if (!item.parentItemCode) return { quantity: item.quantity, rate: item.rate }
  const root = resolveRootAncestor(item, byItemCode)
  if (item.breakdownPercentage == null) throw new ServiceError(`breakdownPercentage is required for line item "${item.description}" (has a parentItemCode)`, 400)
  return { quantity: root.quantity, rate: root.rate * (item.breakdownPercentage / 100) }
}

/**
 * Sub-Task Amount = Main QTY * Main RATE * Breakdown % -- the Owner's exact
 * formula (F4 above). A thin wrapper over deriveLineItemQuantityAndRate so
 * `amount` and the child's own stored quantity/rate columns can never be
 * computed from two different resolutions of "root". Pure, no DB access --
 * independently unit-testable, matching this repo's convention (see
 * firm-billing-service.ts's resolveBillableRate).
 */
export function computeHierarchicalAmount(item: BoqLineItemInput, byItemCode: Map<string, BoqLineItemInput>): number {
  const { quantity, rate } = deriveLineItemQuantityAndRate(item, byItemCode)
  return quantity * rate
}

/** material+labour+equipment costs, then +overhead%, then +profit% -- the standard construction rate-buildup order. Returns null when no cost-component fields are set (a plain BOQ line item with just a quoted rate). */
function computedRate(item: { materialCost: string | null; labourCost: string | null; equipmentCost: string | null; overheadPercent: string | null; profitPercent: string | null }): number | null {
  if (item.materialCost === null && item.labourCost === null && item.equipmentCost === null) return null
  const base = Number(item.materialCost ?? 0) + Number(item.labourCost ?? 0) + Number(item.equipmentCost ?? 0)
  const withOverhead = base * (1 + Number(item.overheadPercent ?? 0) / 100)
  const withProfit = withOverhead * (1 + Number(item.profitPercent ?? 0) / 100)
  return withProfit
}

/**
 * Inserts items in parent-before-child order so parentLineItemId can be set
 * to a real DB id (not just the input's own itemCode) -- items are grouped
 * into "resolvable now" batches: first everything with no parentItemCode,
 * then everything whose parent was resolved in a prior batch, and so on.
 * Detects both an unresolvable parentItemCode and a circular chain the same
 * way computeHierarchicalAmount does, so the error surfaces before any rows
 * are written rather than partway through.
 */
/**
 * R53 / R46M13_TC10_01 -- THE FALSE-POSITIVE SUCCESS GUARD.
 *
 * THE DEFECT: creating a weighted-sub-task BOQ (a parent plus breakdown-
 * percentage children) through the real "New BOQ" dialog showed a green
 * "BOQ created" toast and a cleanly closing dialog -- exactly like a real
 * success -- while the children were not stored. The projexa half of that
 * (a caller that did not check res.ok) is fixed in that repo. THIS is the
 * backend half, and the backend half is the one that matters: the service
 * could return 201 with children silently dropped, so a caller that DID
 * check the status still had nothing to check.
 *
 * BoqLineItemInput is a TypeScript type. Types are erased at runtime, so
 * before this function the request body was never validated at all. Three
 * consequences, all of which produced a 201:
 *
 *   1. A client that spells a key snake_case ("parent_item_code" instead of
 *      "parentItemCode") reads as undefined. Every row then falls into the
 *      first batch as a ROOT: parent_line_item_id null, breakdown_percentage
 *      null, and because deriveLineItemQuantityAndRate returns early when
 *      parentItemCode is unset, child rows store their submitted 0/0 and an
 *      amount of "0". The hierarchy is gone and the response says 201.
 *   2. Duplicate itemCodes silently re-parent -- both the byItemCode map and
 *      idByItemCode keep the LAST writer, so children attach to the wrong
 *      parent with no error.
 *   3. A row missing description/unit hits a raw Postgres 23502 that the
 *      route turns into a generic 500 naming no field.
 *
 * EVERY CHECK HERE NAMES THE FIELD AND THE ROW. "A BOQ without a title is
 * rejected with a message naming the title field" is requirement R-04's
 * standard; there is no reason line items get a lower one.
 */
const SNAKE_CASE_TRAPS: ReadonlyArray<[string, string]> = [
  ["item_code", "itemCode"],
  ["parent_item_code", "parentItemCode"],
  ["breakdown_percentage", "breakdownPercentage"],
  ["activity_id", "activityId"],
  ["material_cost", "materialCost"],
  ["labour_cost", "labourCost"],
  ["equipment_cost", "equipmentCost"],
  ["overhead_percent", "overheadPercent"],
  ["profit_percent", "profitPercent"],
];

/**
 * R53 / R46M13_TC10_01, second pass. The line-item guard below protects the
 * FIELDS of a line item; this protects the KEY that carries them.
 *
 * R-03 rules that "a BOQ may be created with a title and no line items", so
 * an absent or empty lineItems is LEGAL and must stay legal. What is not
 * legal is a caller that sent items under a name this service does not read:
 * that body produces a header-only BOQ and a 201, which is the same
 * false-positive success one level up. Rejecting only the recognised
 * misspellings keeps R-03 intact while closing the hole.
 */
const LINE_ITEMS_KEY_TRAPS = ["line_items", "lineitems", "items", "lines", "boqLineItems", "boq_line_items"] as const;

export function validateBoqBodyShape(input: unknown): void {
  if (!input || typeof input !== "object") return;
  const raw = input as Record<string, unknown>;
  if (raw.lineItems !== undefined) return; // the caller used the right key
  for (const trap of LINE_ITEMS_KEY_TRAPS) {
    if (raw[trap] !== undefined) {
      throw new ServiceError(`"${trap}" is not a recognised field -- use "lineItems"`, 400);
    }
  }
}

export function validateLineItemInputs(items: BoqLineItemInput[]): void {
  const seenItemCodes = new Set<string>();

  items.forEach((item, index) => {
    const where = `line item ${index + 1}${item.itemCode ? ` (${item.itemCode})` : ""}`;
    const raw = item as unknown as Record<string, unknown>;

    // A misspelled key is REJECTED, never ignored. Ignoring it is what
    // silently flattened the hierarchy while reporting success.
    for (const [wrong, right] of SNAKE_CASE_TRAPS) {
      if (raw[wrong] !== undefined) {
        throw new ServiceError(`${where}: "${wrong}" is not a recognised field -- use "${right}"`, 400);
      }
    }

    if (typeof item.description !== "string" || item.description.trim() === "") {
      throw new ServiceError(`${where}: description is required`, 400);
    }
    // A child/sub-task row's unit is real, verbatim stored data (unlike
    // quantity/rate below, which are DERIVED from the root at write time and
    // so are not even type-checked here for a child) -- insertLineItems
    // stores `item.unit` exactly as submitted, with no root-fallback. So a
    // wrong TYPE is still rejected for every row, root or child. What is
    // exempted for a child only is the REQUIREDNESS: Sumeet's real BoQ
    // export ("Sample Scope with Sub Task.xlsx", see construction-boq-
    // import-service.test.ts's "Sumeet real-file shape" describe block)
    // leaves UNIT blank on every unlabeled sub-task row -- only the root
    // task row carries a real unit. Blocking on that blank child cell was
    // the R-70 regression: the dry-run preview (GET /api/scope/import) never
    // calls this function, so the mismatch only ever surfaced on the real
    // commit (POST), always at "line item 2" (the first sub-task row after
    // Sumeet's root item 1.01).
    if (typeof item.unit !== "string") {
      throw new ServiceError(`${where}: unit must be a string`, 400);
    }
    if (!item.parentItemCode && item.unit.trim() === "") {
      throw new ServiceError(`${where}: unit is required`, 400);
    }

    if (item.itemCode) {
      if (seenItemCodes.has(item.itemCode)) {
        // Silently keeping the last one is how children end up under the
        // wrong parent with a 201 and no complaint.
        throw new ServiceError(`${where}: duplicate itemCode "${item.itemCode}" -- item codes must be unique within one BOQ`, 400);
      }
      seenItemCodes.add(item.itemCode);
    }

    // A child's quantity/rate are derived from its root, so they are only
    // checked on roots -- checking them on children would reject exactly the
    // blank fields R-13 says a child is allowed to leave blank.
    if (!item.parentItemCode) {
      for (const key of ["quantity", "rate"] as const) {
        const v = item[key];
        if (v !== undefined && (typeof v !== "number" || !Number.isFinite(v) || v < 0)) {
          throw new ServiceError(`${where}: ${key} must be a non-negative number, got ${JSON.stringify(v)}`, 400);
        }
      }
    }

    if (item.parentItemCode && item.breakdownPercentage === undefined) {
      throw new ServiceError(`${where}: breakdownPercentage is required when parentItemCode is set`, 400);
    }
  });
}

/**
 * R53 / R46M13_TC10_01 -- the assertion that makes "BOQ created" mean it.
 *
 * Runs INSIDE the same transaction as the inserts, so a mismatch rolls the
 * whole BOQ back rather than leaving a half-written one behind. A caller
 * can now trust a 201 absolutely: either every line item the caller sent is
 * stored, or there is no BOQ and an error says how many went missing.
 */
export async function assertLineItemsPersisted(db: TenantDb, boqId: string, expected: number): Promise<void> {
  const stored = await db.query.constructionBoqLineItems.findMany({
    where: eq(constructionBoqLineItems.boqId, boqId),
    columns: { id: true },
  });
  if (stored.length !== expected) {
    throw new ServiceError(
      `BOQ was not created: ${expected} line item(s) submitted but ${stored.length} stored. Nothing was saved.`,
      500
    );
  }
}

/**
 * R67 lane I (WS-I item I-05, R-177): the ONE place a BOQ line's category text
 * is normalised. "", "   " and undefined all become null, and a real value is
 * trimmed. Without this, `""` and `null` would be two different "no category"
 * values in the same column and the Category-wise report's Uncategorized
 * bucket would silently split in two -- the exact class of grouping defect
 * REPORT.GLOBAL's tie check exists to catch. Inner whitespace and case are
 * left exactly as entered: "Gypsum Board" is the customer's own wording, and
 * an importer that case-folded it would rename their categories for them.
 */
export function normalizeCategory(category: string | null | undefined): string | null {
  if (typeof category !== "string") return null
  const trimmed = category.trim()
  return trimmed === "" ? null : trimmed
}

// The revise form gives a line saved without an item code an invented one, `_row_<id>` (the id is a cuid, so it holds no `_`; a de-dup suffix such as
// `_x` or `_1` may follow). See currentLineItemKey below for how a diff resolves it.
const SYNTHETIC_ROW_CODE = /^_row_([^_]+)(?:_.*)?$/
const isInventedRowCode = (code: string | null | undefined): boolean => Boolean(code && SYNTHETIC_ROW_CODE.test(code))
export async function insertLineItems(db: TenantDb, orgId: string, boqId: string, items: BoqLineItemInput[]) {
  if (items.length === 0) return
  const byItemCode = new Map(items.filter((i) => i.itemCode).map((i) => [i.itemCode!, i]))

  const idByItemCode = new Map<string, string>()
  let remaining = items
  while (remaining.length > 0) {
    const [ready, notReady] = [
      remaining.filter((i) => !i.parentItemCode || idByItemCode.has(i.parentItemCode)),
      remaining.filter((i) => i.parentItemCode && !idByItemCode.has(i.parentItemCode)),
    ]
    if (ready.length === 0) {
      throw new ServiceError(`Unresolvable parentItemCode reference(s) among: ${notReady.map((i) => i.itemCode || i.description).join(", ")}`, 400)
    }

    const inserted = await db.insert(constructionBoqLineItems).values(
      ready.map((item) => {
        // F2/F3 (see deriveLineItemQuantityAndRate's own doc comment): a
        // child's quantity/rate are DERIVED from its root ancestor, not
        // whatever this item's own input happened to carry -- amount then
        // falls straight out of those two (F4), no separate root-walk.
        const { quantity, rate } = deriveLineItemQuantityAndRate(item, byItemCode)
        return {
          orgId,
          boqId,
          activityId: item.activityId || null,
          // An invented `_row_<id>` code only exists so parent/child links survive the revise form's round trip; it is never a real item code, so
          // it is not stored (links are resolved below through the INPUT code, in insertion order).
          itemCode: isInventedRowCode(item.itemCode) ? null : item.itemCode || null,
          parentLineItemId: item.parentItemCode ? idByItemCode.get(item.parentItemCode)! : null,
          breakdownPercentage: item.breakdownPercentage !== undefined ? String(item.breakdownPercentage) : null,
          description: item.description,
          unit: item.unit,
          quantity: String(quantity),
          rate: String(rate),
          amount: String(quantity * rate),
          materialCost: item.materialCost !== undefined ? String(item.materialCost) : null,
          labourCost: item.labourCost !== undefined ? String(item.labourCost) : null,
          equipmentCost: item.equipmentCost !== undefined ? String(item.equipmentCost) : null,
          overheadPercent: item.overheadPercent !== undefined ? String(item.overheadPercent) : null,
          profitPercent: item.profitPercent !== undefined ? String(item.profitPercent) : null,
          // R67 lane I (I-03/I-05). normalizeCategory collapses "", "   " and
          // undefined to a single null, so "no category" is ONE value in the
          // database and the Category-wise report's "Uncategorized" bucket
          // means exactly one thing.
          materialAmount: item.materialAmount !== undefined ? String(item.materialAmount) : null,
          manpowerAmount: item.manpowerAmount !== undefined ? String(item.manpowerAmount) : null,
          category: normalizeCategory(item.category),
          // R85 Addendum 3 v4 Phase 7 (D89): the first real write path for
          // these 4 columns -- see BoqLineItemInput's own comment on why
          // this was previously always NULL for every caller. `undefined`
          // still means "not set" (NULL, i.e. NOT_SET per X-04), exactly as
          // it always has for every field in this object.
          qtyProject: item.qtyProject !== undefined ? String(item.qtyProject) : null,
          rateProject: item.rateProject !== undefined ? String(item.rateProject) : null,
          qtyContract: item.qtyContract !== undefined ? String(item.qtyContract) : null,
          rateContract: item.rateContract !== undefined ? String(item.rateContract) : null,
        }
      })
    ).returning({ id: constructionBoqLineItems.id, itemCode: constructionBoqLineItems.itemCode })

    // Postgres returns a multi-row INSERT's rows in the order given, so row i is ready[i]: link by the INPUT code (an invented one is not stored).
    ready.forEach((item, i) => {
      if (item.itemCode) idByItemCode.set(item.itemCode, inserted[i].id)
    })
    remaining = notReady
  }
}

/**
 * R44 seq3: the inverse of insertLineItems' row shape -- turns an already-
 * persisted line item back into the BoqLineItemInput shape createBoqRevision
 * accepts, so "copy the parent BOQ's line items forward" can reuse the exact
 * same insert path a caller-supplied revision uses (no separate "clone" SQL
 * path to keep in sync). `itemCodeById` resolves parentLineItemId (a row id)
 * back to the parent's itemCode, since insertLineItems' hierarchy resolution
 * works off itemCode, not row id.
 */
export function toLineItemInput(item: BoqLineItemRow, itemCodeById: Map<string, string>): BoqLineItemInput {
  return {
    activityId: item.activityId ?? undefined,
    itemCode: item.itemCode ?? undefined,
    parentItemCode: item.parentLineItemId ? itemCodeById.get(item.parentLineItemId) : undefined,
    breakdownPercentage: item.breakdownPercentage !== null ? Number(item.breakdownPercentage) : undefined,
    description: item.description,
    unit: item.unit,
    quantity: Number(item.quantity),
    rate: Number(item.rate),
    materialCost: item.materialCost !== null ? Number(item.materialCost) : undefined,
    labourCost: item.labourCost !== null ? Number(item.labourCost) : undefined,
    equipmentCost: item.equipmentCost !== null ? Number(item.equipmentCost) : undefined,
    overheadPercent: item.overheadPercent !== null ? Number(item.overheadPercent) : undefined,
    profitPercent: item.profitPercent !== null ? Number(item.profitPercent) : undefined,
    // R67 lane I (I-03/I-05): carried forward on a revision like every other
    // per-line field. A revision that dropped the category would silently
    // uncategorise the whole BOQ the first time anyone revised it.
    // `!= null` (loose) rather than the `!== null` used above: these three
    // columns are newer than some callers' row fixtures, and Number(undefined)
    // is NaN -- which would be written back to the revision as a real numeric
    // value. A missing field and a NULL field must both mean "not set".
    materialAmount: item.materialAmount != null ? Number(item.materialAmount) : undefined,
    manpowerAmount: item.manpowerAmount != null ? Number(item.manpowerAmount) : undefined,
    category: item.category ?? undefined,
    // R85 Addendum 3 v4 Phase 7 (D89): REAL BUG FOUND AND FIXED HERE, not
    // just a new feature. Before this line existed, createBoqRevision()'s
    // own "copy every parent line item forward unchanged" default path (the
    // common case: a user creates a new revision and only touches a couple
    // of lines) went through toLineItemInput -> insertLineItems for EVERY
    // line, and because this function never read qtyProject/rateProject/
    // qtyContract/rateContract off the previous row, every revision silently
    // wiped all four columns to NULL for every line, including lines nobody
    // touched. Currently harmless in practice (nothing wrote real values
    // into these columns before Phase 7 -- see BoqLineItemInput's own
    // comment -- so there was nothing yet to lose), but the moment Phase 7's
    // Excel apply path (or any future editor) starts writing real cost/
    // contract data, the very next "Create Revision" click on that BOQ would
    // have discarded it silently. `!= null` (loose), matching
    // materialAmount/manpowerAmount immediately above, for the same reason:
    // a missing field and a NULL field must both mean "not set", never NaN.
    qtyProject: item.qtyProject != null ? Number(item.qtyProject) : undefined,
    rateProject: item.rateProject != null ? Number(item.rateProject) : undefined,
    qtyContract: item.qtyContract != null ? Number(item.qtyContract) : undefined,
    rateContract: item.rateContract != null ? Number(item.rateContract) : undefined,
  }
}

/** Point 154 (R12): Rajat ruled 22 Aug the 25% figure is a COST CEILING, not
 * a margin -- budget = amount * budgetPercentage / 100 (NOT the margin
 * reading, amount * (1 - budgetPercentage/100), which is excluded). Computed
 * at read time, same convention as computedRate() above -- not stored
 * redundantly against the amount/budgetPercentage columns. */
function computedBudget(item: { amount: string; budgetPercentage: string }): number {
  return Number(item.amount) * (Number(item.budgetPercentage) / 100)
}

function withComputedRate(item: typeof constructionBoqLineItems.$inferSelect) {
  return {
    ...item,
    computedRate: computedRate(item),
    computedBudget: computedBudget(item),
    // D91 dual view: projectValue/contractValue/variance/variancePercent/
    // quantityVariance/rateVariance, computed from this row's own
    // qtyProject/rateProject/qtyContract/rateContract -- see
    // boq-dual-view-service.ts's own header for the exact math and NOT_SET
    // rules. Every one of these field names is already in cost-visibility-
    // service.ts's PROJECT_SIDE_COST_FIELDS redaction set except
    // contractValue (deliberately kept visible -- the customer-facing side).
    ...computeBoqLineMoneyView(item),
  }
}

// R67 F-04 (R-060/R-063) was the SAME fix arriving from lane F1, and lands
// here under D-11: F-23's version below is canonical, and F-04's distinct
// capability -- the chain-walked "vs the ORIGINAL revision" figure, which the
// grouped CTE cannot answer because it only ever joins ONE hop to the parent
// -- is folded in as computeChainVariation(), computed in memory over line
// items this transaction has already read. Both lanes' tests are kept.
// R67 F-23 (audit recommendation R-239) -- THE /scope FAN-OUT, CLOSED.
//
// THE MEASURED PROBLEM. /api/v1/construction/boq's GET handler ran
// `Promise.all(boqs.map(getBoq))`, and every getBoq() opens its OWN
// withTenantContext transaction (see that function, unchanged below). A
// five-revision project therefore asked tenant-scoped.ts's FIVE-connection
// pool for five concurrent transactions at once, on top of listBoqs' own --
// the same pool-starvation shape R43_MGR_01 removed from getOrgDashboard.
// PROJEXA then fired one more request per revision (/api/scope/{id}/compare)
// purely to fill the green "Variation vs. prior" cell, so /scope made 22 API
// calls and reached idle at 7.6 s.
//
// WHAT REPLACES IT. ONE transaction, and inside it at most three statements
// regardless of how many revisions the project has:
//   1. the revision headers (as before),
//   2. `include=lineItems` -- every revision's line items in ONE inArray read
//      instead of one getBoq() transaction per revision,
//   3. `include=variation` -- one CTE over construction_boq_line_items grouped
//      by boq_id, joined to each revision's parent through the existing
//      parent_boq_id chain, so the per-row variation figure PROJEXA used to
//      fetch one-request-per-row now arrives with the list.
//
// WHY variationVsPrior IS THE SAME NUMBER THE COMPARE SCREEN SHOWS. The CTE
// computes Σ(quantity × rate) for the child revision minus the same for its
// parent. computeTotalVariation() (below) computes addedTotal − removedTotal +
// Σ changed netVariation over diffLineItems()' key-matched diff. Unchanged
// items contribute 0 to both, added items contribute their full amount to
// both, removed items subtract their full amount in both, and a changed item
// contributes curr.amount − prev.amount in both -- so the two are algebraically
// identical, and `amount` is stored as quantity × rate by insertLineItems().
// The list figure and the compare screen's total can therefore never disagree.
// (The one divergence is pathological: two line items in ONE revision sharing a
// diff key -- same itemCode is already rejected by validateLineItemInputs, same
// description with no itemCode is not -- where diffLineItems' Map keeps the last
// and the sum keeps both. The sum is the correct answer in that case.)
// R67 F-29 (audit recommendation R-273) -- THE COMPARE SUMMARY JOINS THE LIST.
//
// F-23 above put each revision's variation-vs-prior into the list payload and
// deleted the one /api/scope/{id}/compare request PER ROW the /scope screen
// was making to fill a single cell. R-273 finishes the job: the screen also
// wants to show, per revision, HOW BIG that revision is (its line count and
// its total) and how far it moved from the previous one in PERCENT, not only
// in currency -- "+1,005" says nothing about whether that is a rounding error
// or a doubling of the contract.
//
// All five figures come out of the SAME statement the variation already used,
// so `?include=compare` costs no extra round trip over `?include=variation`,
// and asking for both costs one statement, not two. That is the whole point:
// the alternative -- a second endpoint, or a second query -- would reintroduce
// the fan-out this pair of items exists to remove.
//
// deltaPct is NULL, never 0 and never Infinity, when there is no parent or the
// parent totalled zero. A percentage change from nothing is not a number, and
// printing "∞%" or "0%" beside a real increase would be a false statement
// about the project's money.
export type BoqListOptions = {
  /**
   * Comma-separated, mirroring the route's own `?include=`. Recognised values:
   * `lineItems` (every revision's line items, batched), `variation`
   * (variationVsPrior + lineDelta per revision) and `compare` (the
   * lineCount / total / deltaAmount / deltaPct summary). Anything else is
   * ignored -- an unknown include must never fail a list a caller can
   * otherwise read.
   */
  include?: string | null
}

export type BoqRevisionVariation = {
  /** Σ(quantity × rate) here minus Σ(quantity × rate) on the parent revision. null on a baseline (no parent). */
  variationVsPrior: number | null
  /** line-item count here minus line-item count on the parent revision. null on a baseline. */
  lineDelta: number | null
}

export type BoqRevisionCompare = {
  /** How many line items this revision has. */
  lineCount: number
  /** Σ(quantity × rate) over this revision's own line items. */
  total: number
  /** total(this) − total(parent). null on a baseline -- the same number as variationVsPrior. */
  deltaAmount: number | null
  /** That delta as a percentage of the parent's total. null on a baseline OR when the parent totalled zero. */
  deltaPct: number | null
}

/**
 * R67 F-04 (R-060/R-063). The variation figures that CANNOT come out of F-23's
 * grouped CTE, because that statement joins exactly one hop (parent_boq_id) and
 * this pair has to walk the whole revision chain back to its root.
 */
export type ChainVariation = {
  /** Change against the IMMEDIATE parent revision. null (never 0) on a baseline. */
  totalVariation: number | null
  /** Change against the ROOT of this revision chain. null on the root itself. */
  totalVariationVsOriginal: number | null
}

export type BoqListRow = typeof constructionBoqs.$inferSelect &
  Partial<BoqRevisionVariation> &
  Partial<ChainVariation> & {
    lineItems?: ReturnType<typeof withComputedRate>[]
    compare?: BoqRevisionCompare
  }

export function parseBoqInclude(include: string | null | undefined): {
  lineItems: boolean
  variation: boolean
  compare: boolean
  /** PROJEXA G-12: headers only -- the caller does not want any line item (see the v1 BOQ list route). */
  headers: boolean
} {
  const parts = new Set(
    (include ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
  )
  return {
    lineItems: parts.has("lineItems"),
    variation: parts.has("variation"),
    compare: parts.has("compare"),
    headers: parts.has("headers"),
  }
}

type RevisionSummary = BoqRevisionVariation & BoqRevisionCompare

/**
 * The per-revision summary, in ONE statement, however many revisions there are.
 *
 * `revision` is this project's whole chain, so a parent is always resolvable
 * inside the same CTE -- createBoqRevision() always writes the child with its
 * parent's projectId, so a chain never crosses projects.
 *
 * R67 F-29 widened this from two columns to five. It is deliberately still one
 * statement and one pass: `variation` and `compare` are two views of the same
 * grouped aggregate, and computing them separately would put back exactly the
 * per-revision fan-out F-23 removed.
 */
async function loadRevisionSummaries(
  db: TenantDb,
  orgId: string,
  projectId: string
): Promise<Map<string, RevisionSummary>> {
  const raw = await db.execute(sql`
    WITH revision AS (
      SELECT id, parent_boq_id
      FROM compliance.construction_boqs
      WHERE org_id = ${orgId} AND project_id = ${projectId}
    ),
    totals AS (
      SELECT li.boq_id AS boq_id,
             -- total is ROOT lines only (A7/R-32): a sub-task's money is already inside its root line, so adding
             -- it again overstated the BOQ (5,000 showed as 7,500). all_total keeps every line so a sub-task
             -- breakdown-% change still registers as a variation (R-24) -- variation is a change measure, not a total.
             coalesce(sum(li.quantity * li.rate) FILTER (WHERE li.parent_line_item_id IS NULL), 0)::float AS total,
             coalesce(sum(li.quantity * li.rate), 0)::float AS all_total,
             count(*)::int AS line_count
      FROM compliance.construction_boq_line_items li
      JOIN revision r ON r.id = li.boq_id
      GROUP BY li.boq_id
    )
    SELECT r.id AS boq_id,
           coalesce(c.total, 0)::float AS total,
           coalesce(c.line_count, 0)::int AS line_count,
           CASE WHEN r.parent_boq_id IS NULL THEN NULL
                ELSE (coalesce(c.all_total, 0) - coalesce(p.all_total, 0))::float END AS variation_vs_prior,
           CASE WHEN r.parent_boq_id IS NULL THEN NULL
                ELSE (coalesce(c.line_count, 0) - coalesce(p.line_count, 0))::int END AS line_delta,
           -- NULLIF, not a division: a percentage change from a parent that
           -- totalled nothing is not a number, and "∞%" or "0%" beside a real
           -- increase would be a false statement about the project's money.
           CASE WHEN r.parent_boq_id IS NULL THEN NULL
                ELSE ((coalesce(c.all_total, 0) - coalesce(p.all_total, 0))
                      / NULLIF(coalesce(p.all_total, 0), 0) * 100)::float END AS delta_pct
    FROM revision r
    LEFT JOIN totals c ON c.boq_id = r.id
    LEFT JOIN totals p ON p.boq_id = r.parent_boq_id
  `)
  // postgres.js (production) returns the rows as the array itself; PGlite's drizzle driver (the tests) wraps them in
  // { rows }. Accept both so the same statement is testable on real SQL.
  const rows = (Array.isArray(raw) ? raw : (raw as { rows: unknown[] }).rows) as {
    boq_id: string
    total: number | null
    line_count: number | null
    variation_vs_prior: number | null
    line_delta: number | null
    delta_pct: number | null
  }[]

  return new Map(
    rows.map((r) => {
      const deltaAmount = r.variation_vs_prior === null ? null : Number(r.variation_vs_prior)
      return [
        r.boq_id,
        {
          variationVsPrior: deltaAmount,
          lineDelta: r.line_delta === null ? null : Number(r.line_delta),
          lineCount: Number(r.line_count ?? 0),
          total: Number(r.total ?? 0),
          deltaAmount,
          deltaPct: r.delta_pct === null ? null : Number(r.delta_pct),
        },
      ]
    })
  )
}

/** A revision with no rows in the summary at all -- a chain member the CTE
 *  could not see. Zeroes for its own size (it genuinely has no line items) and
 *  nulls for every comparison, which is the honest answer to "how far did it
 *  move" when we do not know. */
const EMPTY_REVISION_SUMMARY: RevisionSummary = {
  variationVsPrior: null,
  lineDelta: null,
  lineCount: 0,
  total: 0,
  deltaAmount: null,
  deltaPct: null,
}

/**
 * A project's BOQ headers in the one list order every "latest BOQ" reader relies on. Shared by listBoqs() and
 * listBoqsPage() (PROJEXA-BUILD-001 U-27) so the two can never order them, and so resolve "current", differently.
 */
function findProjectBoqHeadersWithDb(db: TenantDb, orgId: string, projectId: string) {
  return db.query.constructionBoqs.findMany({
    where: and(eq(constructionBoqs.orgId, orgId), eq(constructionBoqs.projectId, projectId)),
    // Point 177/E-116 fix: version DESC alone has no stable tiebreaker when a
    // project has two or more INDEPENDENT (non-revision-chain) BOQs at the
    // same version -- Postgres then returns them in an arbitrary physical
    // order, so callers like work-progress/report/route.ts's
    // `boqs.find(b => b.status !== "superseded")` silently picked whichever
    // one the engine happened to return first, not the actual most-recent
    // one. createdAt DESC as a secondary key makes the order deterministic
    // and matches the intuitive meaning of "latest" when versions tie.
    orderBy: (t, { desc }) => [desc(t.version), desc(t.createdAt)],
  })
}

export async function listBoqs(
  ctx: { orgId: string },
  projectId: string,
  options: BoqListOptions = {}
): Promise<BoqListRow[]> {
  const include = parseBoqInclude(options.include)
  return withTenantContext({ orgId: ctx.orgId }, async (db) => {
    const boqs = await findProjectBoqHeadersWithDb(db, ctx.orgId, projectId)
    // Every existing caller passes no options and keeps getting exactly the
    // headers it got before -- one statement, one transaction.
    if (boqs.length === 0 || (!include.lineItems && !include.variation && !include.compare)) return boqs

    const boqIds = boqs.map((b) => b.id)
    const lineItemsByBoq = new Map<string, ReturnType<typeof withComputedRate>[]>()
    // R67 F-04: the RAW rows are kept beside the computed ones so the
    // chain-walked figures below cost no second read and no second statement.
    const rawLineItemsByBoq = new Map<string, BoqLineItemRow[]>()
    if (include.lineItems) {
      const rows = await db.query.constructionBoqLineItems.findMany({
        where: inArray(constructionBoqLineItems.boqId, boqIds),
      })
      for (const row of rows) {
        const list = lineItemsByBoq.get(row.boqId) ?? []
        list.push(withComputedRate(row))
        lineItemsByBoq.set(row.boqId, list)
        const raw = rawLineItemsByBoq.get(row.boqId) ?? []
        raw.push(row)
        rawLineItemsByBoq.set(row.boqId, raw)
      }
    }

    // R67 F-29: ONE statement serves both `variation` and `compare` -- they are
    // two projections of the same grouped aggregate, so asking for both costs
    // exactly what asking for either costs.
    const summaryByBoq =
      include.variation || include.compare
        ? await loadRevisionSummaries(db, ctx.orgId, projectId)
        : new Map<string, RevisionSummary>()

    // R67 F-04 (R-060/R-063), folded onto F-23's one-statement list under D-11.
    // `variationVsPrior` above is the SQL aggregate against the IMMEDIATE
    // parent; these two walk the parentBoqId chain in memory, which is the only
    // way to answer "how far has this revision moved from the ORIGINAL?"
    // without a second query. Computed only when the line items are already in
    // hand AND variation was asked for, so no caller pays for a figure it did
    // not request and F-23's statement count is unchanged.
    const chainVariationByBoq =
      include.lineItems && include.variation
        ? computeChainVariation(boqs, rawLineItemsByBoq)
        : new Map<string, ChainVariation>()

    return boqs.map((boq) => {
      const summary = summaryByBoq.get(boq.id) ?? EMPTY_REVISION_SUMMARY
      return {
        ...boq,
        ...(include.lineItems ? { lineItems: lineItemsByBoq.get(boq.id) ?? [] } : {}),
        // D91: same whole-BOQ dual view as getBoq()/getBoqRow() above --
        // "at every stage" includes the list screen, not just the object
        // page. Computed from the RAW rows (rawLineItemsByBoq), same as the
        // chain-variation figures just below, so this costs no second query.
        ...(include.lineItems
          ? {
              moneyView: rollUpRootLines(rawLineItemsByBoq.get(boq.id) ?? []),
              costCoverage: computeCostCoverage(rawLineItemsByBoq.get(boq.id) ?? []),
            }
          : {}),
        ...(include.variation
          ? { variationVsPrior: summary.variationVsPrior, lineDelta: summary.lineDelta }
          : {}),
        ...(chainVariationByBoq.get(boq.id) ?? {}),
        ...(include.compare
          ? {
              compare: {
                lineCount: summary.lineCount,
                total: summary.total,
                deltaAmount: summary.deltaAmount,
                deltaPct: summary.deltaPct,
              },
            }
          : {}),
      }
    })
  })
}

/**
 * R67 F-04 (R-060/R-063). The chain-walked variation figures, over line items
 * the caller has already loaded -- no query of its own, by construction.
 *
 * The arithmetic is NOT reimplemented: it reuses the exact `diffLineItems` +
 * `computeTotalVariation` pair compareBoq() uses, so a list row's figure and
 * the compare screen's figure cannot disagree.
 *
 * Both are null (never 0) when they do not apply: a baseline revision has no
 * prior and no original to differ from, and "no baseline" is not "no change".
 */
function computeChainVariation<B extends { id: string; parentBoqId: string | null }>(
  boqs: B[],
  itemsByBoqId: Map<string, BoqLineItemRow[]>
): Map<string, ChainVariation> {
  const boqById = new Map(boqs.map((b) => [b.id, b]))

  function originalBoqId(startId: string): string {
    let currentId = startId
    const seen = new Set<string>([startId])
    for (;;) {
      const parentId = boqById.get(currentId)?.parentBoqId
      // Stops at a null parent, a parent outside this project's list, or a
      // cycle -- all three mean "this is as far back as we can honestly go".
      // parentBoqId is plain data: a looped chain must degrade to a null
      // cell, never hang the list.
      if (!parentId || !boqById.has(parentId) || seen.has(parentId)) return currentId
      seen.add(parentId)
      currentId = parentId
    }
  }

  function variationBetween(baselineBoqId: string | undefined, currentItems: BoqLineItemRow[]): number | null {
    if (!baselineBoqId) return null
    return computeTotalVariation(diffLineItems(itemsByBoqId.get(baselineBoqId) ?? [], currentItems))
  }

  return new Map<string, ChainVariation>(
    boqs.map((boq) => {
      const lineItems = itemsByBoqId.get(boq.id) ?? []
      const rootId = originalBoqId(boq.id)
      return [
        boq.id,
        {
          totalVariation: variationBetween(
            boq.parentBoqId && boqById.has(boq.parentBoqId) ? boq.parentBoqId : undefined,
            lineItems
          ),
          totalVariationVsOriginal: rootId === boq.id ? null : variationBetween(rootId, lineItems),
        },
      ]
    })
  )
}

// ─── R67 lane D22 (item D-64, rec R-230) ──────────────────────────────────
// ONE LINE VOCABULARY. A BOQ line is a code plus a description ("R60SK-A --
// R60 skiphop sub"); everywhere it appeared as a 25-character cuid the screen
// was unusable -- the Work Progress list printed the id in its "BOQ line"
// column, and the Daily Entry form offered a flat native <select> of every
// line in the BOQ with no way to search it. These helpers give the form, the
// chat's record step and the reports one lookup to share, so all three name a
// line the same way.

export type BoqLineOption = {
  /** Kept for React keys and for the write payload -- never printed on screen. */
  id: string
  boqId: string
  boqTitle: string
  boqVersion: number
  code: string | null
  description: string
  unit: string
  /** The line's rate, so a consumer that shows a derived rate does not need a second fetch of the whole BOQ. */
  rate: number
  quantity: number
  quantityDone: number
  /** quantity - quantityDone, floored at 0: over-recording must not read as negative work left. */
  remainingQuantity: number
  /** A parent line's quantity is delivered through its children, so it cannot be recorded against directly. */
  isParent: boolean
}

/**
 * Pure: does a line match what was typed?
 *
 * Matched against BOTH code and description, case-insensitively, as a
 * substring -- a QS types "R60SK", a site engineer types "skiphop", and both
 * have to find the same line. An empty query matches everything, so the picker
 * is usable before a key is pressed.
 */
export function matchesBoqLineQuery(line: { itemCode: string | null; description: string }, q?: string): boolean {
  const needle = (q ?? "").trim().toLowerCase()
  if (!needle) return true
  return (line.itemCode ?? "").toLowerCase().includes(needle) || line.description.toLowerCase().includes(needle)
}

/**
 * Pure: assembles the option list from persisted rows plus the quantity
 * recorded against each.
 *
 * Ordered by code when there is one, then by description, so the list reads in
 * the same order as the BOQ itself rather than in insertion order.
 */
export function toBoqLineOptions(
  boq: { id: string; title: string; version: number },
  rows: BoqLineItemRow[],
  quantityDoneById: Map<string, number>
): BoqLineOption[] {
  const parentIds = new Set(rows.map((r) => r.parentLineItemId).filter((v): v is string => !!v))
  return rows
    .map((r) => {
      const quantity = Number(r.quantity) || 0
      const quantityDone = quantityDoneById.get(r.id) ?? 0
      return {
        id: r.id,
        boqId: boq.id,
        boqTitle: boq.title,
        boqVersion: boq.version,
        code: r.itemCode,
        description: r.description,
        unit: r.unit,
        // computedRate() is the same read-time derivation getBoq() applies to
        // a rate-analysis line (material+labour+equipment with overhead and
        // profit); it returns null when the line has no cost buildup, in which
        // case the stored rate IS the rate.
        rate: computedRate(r) ?? Number(r.rate) ?? 0,
        quantity,
        quantityDone,
        remainingQuantity: Math.max(0, quantity - quantityDone),
        isParent: parentIds.has(r.id),
      }
    })
    .sort((a, b) => (a.code ?? "￿").localeCompare(b.code ?? "￿") || a.description.localeCompare(b.description))
}

/**
 * Pure: which BOQ of a project a line lookup should read when the caller names
 * none -- approved, else submitted, else the highest version.
 *
 * This is the SAME resolution the Work Progress form has always applied
 * client-side; naming it here means the form, the chat and the reports cannot
 * end up looking at three different revisions.
 */
export function resolveCurrentBoq<T extends { status: string; version: number; createdAt: Date }>(boqs: T[]): T | null {
  if (boqs.length === 0) return null
  return (
    boqs.find((b) => b.status === "approved") ??
    boqs.find((b) => b.status === "submitted") ??
    [...boqs].sort((a, b) => b.version - a.version || b.createdAt.getTime() - a.createdAt.getTime())[0]!
  )
}

/**
 * The searchable BOQ line list behind the Daily Entry picker, the chat's record
 * step and the work-progress list's own link targets.
 *
 * ONE transaction, and one grouped aggregate for the quantity recorded -- not
 * one query per line. /scope's own 8-second load is caused by exactly that
 * mistake (a withTenantContext per BOQ on a 5-connection pool), and a picker
 * that fires on every keystroke cannot afford to repeat it.
 */
export async function listBoqLineOptions(
  ctx: { orgId: string },
  filters: { projectId: string; q?: string; boqId?: string; limit?: number }
): Promise<{ boq: { id: string; title: string; version: number; status: string } | null; lines: BoqLineOption[] }> {
  if (!filters.projectId) throw new ServiceError("projectId is required", 400)
  const limit = Math.min(200, Math.max(1, filters.limit ?? 50))

  return withTenantContext({ orgId: ctx.orgId }, async (db) => {
    const boqs = await db.query.constructionBoqs.findMany({
      where: and(eq(constructionBoqs.orgId, ctx.orgId), eq(constructionBoqs.projectId, filters.projectId)),
    })
    const boq = filters.boqId ? boqs.find((b) => b.id === filters.boqId) ?? null : resolveCurrentBoq(boqs)
    // A project with no BOQ yet is the normal first-week state, not an error:
    // the picker simply has nothing to offer and says so.
    if (!boq) return { boq: null, lines: [] }

    const rows = await db.query.constructionBoqLineItems.findMany({ where: eq(constructionBoqLineItems.boqId, boq.id) })
    const matching = rows.filter((r) => matchesBoqLineQuery(r, filters.q))
    // The quantity aggregate is only worth fetching for the lines that survived
    // the filter -- a one-character query on a 900-line BOQ otherwise sums the
    // whole project to render ten options.
    const ids = matching.map((r) => r.id).slice(0, limit)
    const quantityDoneById = ids.length ? await loadDeltaQuantityByLineItem(db, ctx.orgId, ids) : new Map<string, number>()
    const lines = toBoqLineOptions(boq, matching.filter((r) => ids.includes(r.id)), quantityDoneById)
    return { boq: { id: boq.id, title: boq.title, version: boq.version, status: boq.status }, lines }
  })
}

/**
 * Sum of DELTA quantity_done per BOQ line -- one grouped query.
 *
 * DELTA only, deliberately: a SNAPSHOT entry replaces the running total rather
 * than adding to it (see constructionWorkProgressEntries.entryBasis), so
 * summing both together would double-count. This is the same rule
 * construction-progress-service.ts's roll-up already applies.
 */
export async function loadDeltaQuantityByLineItem(db: TenantDb, orgId: string, lineItemIds: string[]): Promise<Map<string, number>> {
  if (lineItemIds.length === 0) return new Map()
  const rows = await db
    .select({
      boqLineItemId: constructionWorkProgressEntries.boqLineItemId,
      total: sql<number>`coalesce(sum(${constructionWorkProgressEntries.quantityDone}), 0)::float`,
    })
    .from(constructionWorkProgressEntries)
    .where(and(
      eq(constructionWorkProgressEntries.orgId, orgId),
      inArray(constructionWorkProgressEntries.boqLineItemId, lineItemIds),
      eq(constructionWorkProgressEntries.entryBasis, "DELTA")
    ))
    .groupBy(constructionWorkProgressEntries.boqLineItemId)
  return new Map(rows.filter((r) => !!r.boqLineItemId).map((r) => [r.boqLineItemId!, Number(r.total)]))
}

/**
 * The pure, DB-free half of listBoqs() -- grouping + the two chain variation
 * figures -- extracted so it is independently unit-testable without a live
 * database, exactly as diffLineItems/computeHierarchicalAmount/
 * resolveProgressByLineItem already are in this file.
 */
export function buildBoqListRows<B extends { id: string; parentBoqId: string | null }>(
  boqs: B[],
  allLineItems: BoqLineItemRow[]
) {
  const itemsByBoqId = new Map<string, BoqLineItemRow[]>()
  for (const item of allLineItems) {
    const list = itemsByBoqId.get(item.boqId)
    if (list) list.push(item)
    else itemsByBoqId.set(item.boqId, [item])
  }

  const chainVariationByBoq = computeChainVariation(boqs, itemsByBoqId)

  return boqs.map((boq) => ({
    ...boq,
    lineItems: (itemsByBoqId.get(boq.id) ?? []).map(withComputedRate),
    ...chainVariationByBoq.get(boq.id)!,
  }))
}

// ─── PROJEXA-BUILD-001 U-27 (BR-403, BR-404; D-11 as amended by PMD-09 and AM-088) ─────────────────────────────────
// KEYSET PAGINATION OF BOQ LINE ITEMS ON (boq_id, id).
//
// THE MEASURED PROBLEM. GET /api/v1/construction/boq?projectId= calls listBoqs() with include=lineItems, which reads
// every line item of every BOQ of the project in one statement and returns all of them. On the largest live project
// (dd486dad, 2026-09-25) that was 5,924 BOQ headers and 10,907 line items, 7,561,948 bytes of line-item JSON, while
// the database time was 13 to 17 ms: the cost is the response, not the query. getBoq() has the same shape for one BOQ.
// Most of those headers are test residue (independent BOQs of 1 to 4 lines; the largest BOQ on the whole live database
// has 153 lines), and the headers are over 1 MB on their own: the project's 6,702 headers read again later the same
// day were 4,343,207 bytes of row JSON with no line item at all.
//
// WHAT listBoqsPage() RETURNS. The headers of ONE revision chain, every construction_boqs column kept on each, in
// listBoqs() order: the selected revision and the older revisions it supersedes (plus the newer ones that supersede it
// when an older revision is selected). Only the selected revision's header carries `lineItems`, and those are one page
// of the keyset read below. The selected revision is `revision` when given, else the revision the cursor points into,
// else resolveCurrentBoq() over the project's headers (approved, else submitted, else highest version: the same
// "current" the Work Progress form, the chat and the reports already use). BOQs of the project outside that chain are
// not in the response; `?revision=<boqId>` selects another chain.
//
// WHOLE-REVISION FIGURES. moneyView/costCoverage (and, with include=variation, totalVariation/totalVariationVsOriginal)
// are sums over every line of a revision, so they come from one read of the chain's lines (bounded by the chain, never
// by the project), computed by the same functions listBoqs() uses. Only the `lineItems` array is paged.
//
// ONE TRANSACTION. Every read above runs inside the single withTenantContext of the call, through the *WithDb
// helpers, never a nested one (see listBoqs()'s own header on the five-connection pool).
//
// NOTHING CHANGES WITH THE FLAG OFF. listBoqs() and getBoq() send the same statements and return the same shapes as
// before (their header read and baseline lookup moved into findProjectBoqHeadersWithDb()/loadBaselineInfoWithDb(),
// unchanged, so the paged variants share them). Only the two v1 routes call the paged variants, and only when
// BUILD001_BOQ_KEYSET_PAGINATION is on (read per request, src/lib/boq-line-keyset.ts); every other caller of listBoqs()
// and getBoq() (reports, Excel round trip, scenarios, share links) keeps reading every line.

/** A page request as the route receives it: both values are the raw query-string text, validated here. */
export type BoqLinePageParams = {
  /** The nextCursor of a previous page, unchanged. */
  cursor?: string | null
  /** Page size, 1 to 200, default 50. */
  limit?: string | number | null
}

function parseBoqLinePageParams(params: BoqLinePageParams): { after: BoqLineCursor | null; limit: number } {
  const limit = parseBoqLinePageLimit(params.limit)
  if (limit === null) throw new ServiceError(`limit must be a whole number from 1 to ${BOQ_LINE_PAGE_MAX_LIMIT}`, 400)
  if (params.cursor === null || params.cursor === undefined || params.cursor === "") return { after: null, limit }
  const after = decodeBoqLineCursor(params.cursor)
  if (!after) throw new ServiceError("cursor is not a valid BOQ line cursor", 400)
  return { after, limit }
}

/**
 * THE KEYSET READER (BR-403). One page of the line items of `boqIds` in (boq_id, id) byte order, strictly after
 * `after`. It reads at most `limit + 1` rows: the extra row is never returned, it only says whether another page
 * exists, so `hasMore` is exact and `nextCursor` is null on the last page instead of pointing at an empty one.
 *
 * COLLATE "C" on both the ORDER BY and the row comparison: the two must use the same order or a page boundary skips
 * or repeats rows, and byte order is the one JavaScript and every client agree on. The cursor values are bound
 * parameters, never spliced into the SQL text. Index note (2026-09-25, read-only catalog query): the table has
 * idx_construction_boq_line_items_boq_id (boq_id) but no (boq_id, id) index and none in the "C" collation, so the
 * boq_id filter is index-assisted and the id order is a sort over one BOQ's rows (153 at most today).
 */
export async function readBoqLineItemPageWithDb(
  db: TenantDb,
  boqIds: string[],
  page: { after: BoqLineCursor | null; limit: number }
): Promise<{ rows: BoqLineItemRow[]; nextCursor: string | null; hasMore: boolean }> {
  if (boqIds.length === 0) return { rows: [], nextCursor: null, hasMore: false }
  const t = constructionBoqLineItems
  const rows = await db
    .select()
    .from(t)
    .where(
      and(
        inArray(t.boqId, boqIds),
        page.after
          ? sql`(${t.boqId} COLLATE "C", ${t.id} COLLATE "C") > (${page.after.boqId}::text, ${page.after.id}::text)`
          : undefined
      )
    )
    .orderBy(sql`${t.boqId} COLLATE "C"`, sql`${t.id} COLLATE "C"`)
    .limit(page.limit + 1)
  const hasMore = rows.length > page.limit
  const pageRows = hasMore ? rows.slice(0, page.limit) : rows
  const last = pageRows[pageRows.length - 1]
  return {
    rows: pageRows,
    hasMore,
    nextCursor: hasMore && last ? encodeBoqLineCursor({ boqId: last.boqId, id: last.id }) : null,
  }
}

export type BoqListPage = {
  /** The selected revision chain's headers (see the section header above); only the selected one has lineItems. */
  boqs: BoqListRow[]
  /** The BOQ whose line items `boqs` carries a page of; null when the project has no BOQ. */
  revision: string | null
  limit: number
  nextCursor: string | null
  hasMore: boolean
}

export type BoqListPageOptions = BoqListOptions &
  BoqLinePageParams & {
    /** A BOQ id of this project: page its line items instead of the current revision's. */
    revision?: string | null
  }

/**
 * BR-403/BR-404: the paged list behind GET /api/v1/construction/boq when BUILD001_BOQ_KEYSET_PAGINATION is on. See
 * the section header above for what it returns and why. `include` keeps its listBoqs() meaning for `variation` and
 * `compare`; line items are always included (one page of the selected revision).
 */
export async function listBoqsPage(ctx: { orgId: string }, projectId: string, options: BoqListPageOptions = {}): Promise<BoqListPage> {
  const include = parseBoqInclude(options.include)
  const { after, limit } = parseBoqLinePageParams(options)
  const requested = options.revision ? options.revision : null
  if (requested && after && after.boqId !== requested) {
    throw new ServiceError("cursor belongs to a different revision than the one requested", 400)
  }

  return withTenantContext({ orgId: ctx.orgId }, async (db) => {
    const headers = await findProjectBoqHeadersWithDb(db, ctx.orgId, projectId)
    const selectedId = requested ?? after?.boqId ?? resolveCurrentBoq(headers)?.id ?? null
    if (selectedId === null) return { boqs: [], revision: null, limit, nextCursor: null, hasMore: false }
    const selected = headers.find((b) => b.id === selectedId)
    if (!selected) {
      // `headers` is already this organisation's and this project's: a cursor naming any other BOQ is refused here,
      // before a single line item is read.
      if (!requested) throw new ServiceError("cursor does not belong to a BOQ of this project", 400)
      throw new ServiceError("BOQ not found", 404)
    }

    const chain = resolveRevisionChain(headers, selected.id)
    const chainRows = await db.query.constructionBoqLineItems.findMany({
      where: inArray(constructionBoqLineItems.boqId, chain.map((b) => b.id)),
    })
    const rawLineItemsByBoq = new Map<string, BoqLineItemRow[]>()
    for (const row of chainRows) {
      const list = rawLineItemsByBoq.get(row.boqId)
      if (list) list.push(row)
      else rawLineItemsByBoq.set(row.boqId, [row])
    }
    const page = await readBoqLineItemPageWithDb(db, [selected.id], { after, limit })

    const summaryByBoq =
      include.variation || include.compare
        ? await loadRevisionSummaries(db, ctx.orgId, projectId)
        : new Map<string, RevisionSummary>()
    const chainVariationByBoq = include.variation
      ? computeChainVariation(chain, rawLineItemsByBoq)
      : new Map<string, ChainVariation>()

    const boqs: BoqListRow[] = chain.map((boq) => {
      const summary = summaryByBoq.get(boq.id) ?? EMPTY_REVISION_SUMMARY
      return {
        ...boq,
        ...(boq.id === selected.id ? { lineItems: page.rows.map(withComputedRate) } : {}),
        moneyView: rollUpRootLines(rawLineItemsByBoq.get(boq.id) ?? []),
        costCoverage: computeCostCoverage(rawLineItemsByBoq.get(boq.id) ?? []),
        ...(include.variation
          ? { variationVsPrior: summary.variationVsPrior, lineDelta: summary.lineDelta }
          : {}),
        ...(chainVariationByBoq.get(boq.id) ?? {}),
        ...(include.compare
          ? {
              compare: {
                lineCount: summary.lineCount,
                total: summary.total,
                deltaAmount: summary.deltaAmount,
                deltaPct: summary.deltaPct,
              },
            }
          : {}),
      }
    })
    return { boqs, revision: selected.id, limit, nextCursor: page.nextCursor, hasMore: page.hasMore }
  })
}

export async function getBoq(ctx: { orgId: string }, boqId: string) {
  return withTenantContext({ orgId: ctx.orgId }, async (db) => {
    const boq = await db.query.constructionBoqs.findFirst({ where: and(eq(constructionBoqs.id, boqId), eq(constructionBoqs.orgId, ctx.orgId)) })
    if (!boq) throw new ServiceError("BOQ not found", 404)
    const lineItems = await db.query.constructionBoqLineItems.findMany({ where: eq(constructionBoqLineItems.boqId, boqId) })
    return {
      ...boq,
      lineItems: lineItems.map(withComputedRate),
      // D91: the whole-BOQ dual view, root lines only (A7/R-32 -- sub-tasks
      // never double-count) -- internal and customer-facing totals side by
      // side, at this stage (the object page), same as every other stage
      // per the SINGLE PRODUCER RULE. costCoverage (Phase 2 2-08) lets the
      // screen say "priced on X% of contract value" instead of a confident
      // number built on mostly-blank cost data.
      moneyView: rollUpRootLines(lineItems),
      costCoverage: computeCostCoverage(lineItems),
      // R85 Addendum 3 v4, Phase 2 (gate 2-02): lets the grid pre-emptively
      // disable/explain a locked contract-side cell. See
      // loadBaselineInfoWithDb() below for why, and why it is wrapped.
      ...(await loadBaselineInfoWithDb(db, boqId)),
    }
  })
}

/**
 * R85 Addendum 3 v4, Phase 2 (gate 2-02): lets the grid pre-emptively
 * disable/explain a locked contract-side cell instead of only
 * discovering the lock reactively from a 409 on the first edit
 * attempt. "Confirmed" is Phase 3/E2's own event (>=1 boq_baseline
 * row) -- reusing listBaselineVersionsWithDb rather than re-deriving
 * it a second way (X-27 single-producer discipline extended to "is
 * this BOQ confirmed", the same reasoning updateLineItemMoneyFields
 * already applies to the lock check itself). Not cost data -- safe on
 * both the internal and the `?view=customer` branch alike.
 *
 * WRAPPED, DELIBERATELY: a real regression was found and fixed here --
 * dozens of this codebase's own EXISTING unit tests construct a
 * reduced fake `db` covering only the tables their own fixture cares
 * about (an established, widespread convention in this repo, not a
 * one-off), and getBoq() is called from many of them with no
 * `query.boqBaseline` on that fake at all. An unguarded call crashed
 * the WHOLE response (a TypeError, not a graceful degrade) for every
 * one of those pre-existing tests -- confirmed live via a real CI run
 * on this PR, not assumed. This is genuinely supplementary UI
 * metadata, not core to the response, so a lookup failure here
 * degrades to "no baseline info available" rather than breaking
 * getBoq() for every caller that doesn't happen to care about it.
 *
 * PROJEXA-BUILD-001 U-27: moved out of getBoq() unchanged so getBoqPage() carries the same three fields.
 */
async function loadBaselineInfoWithDb(db: TenantDb, boqId: string) {
  try {
    const baselines = await listBaselineVersionsWithDb(db, boqId)
    const latest = baselines[baselines.length - 1]
    return {
      hasConfirmedBaseline: baselines.length > 0,
      // R-100: only a baseline WITH figures locks the contract side; the grid should lock on this, not on hasConfirmedBaseline.
      contractSideLocked: latestBaselineWithFigures(baselines) !== null,
      latestBaselineVersion: latest?.version ?? null,
      latestBaselineConfirmedAt: latest?.confirmedAt ?? null,
    }
  } catch {
    return { hasConfirmedBaseline: false, contractSideLocked: false, latestBaselineVersion: null, latestBaselineConfirmedAt: null }
  }
}

/**
 * PROJEXA-BUILD-001 U-27 (BR-403): getBoq() with ONE PAGE of line items, for GET /api/v1/construction/boq/[id] when
 * BUILD001_BOQ_KEYSET_PAGINATION is on. Same header, same whole-BOQ moneyView/costCoverage (computed from every line,
 * so a total never shrinks to one page), same baseline fields; `lineItems` is the page and `limit`/`nextCursor`/
 * `hasMore` say where it sits. A cursor minted for another BOQ is refused (400) before the transaction opens.
 */
export async function getBoqPage(ctx: { orgId: string }, boqId: string, params: BoqLinePageParams = {}) {
  const { after, limit } = parseBoqLinePageParams(params)
  if (after && after.boqId !== boqId) throw new ServiceError("cursor belongs to a different BOQ", 400)
  return withTenantContext({ orgId: ctx.orgId }, async (db) => {
    const boq = await db.query.constructionBoqs.findFirst({ where: and(eq(constructionBoqs.id, boqId), eq(constructionBoqs.orgId, ctx.orgId)) })
    if (!boq) throw new ServiceError("BOQ not found", 404)
    const allLines = await db.query.constructionBoqLineItems.findMany({ where: eq(constructionBoqLineItems.boqId, boqId) })
    const page = await readBoqLineItemPageWithDb(db, [boqId], { after, limit })
    return {
      ...boq,
      lineItems: page.rows.map(withComputedRate),
      moneyView: rollUpRootLines(allLines),
      costCoverage: computeCostCoverage(allLines),
      ...(await loadBaselineInfoWithDb(db, boqId)),
      limit,
      nextCursor: page.nextCursor,
      hasMore: page.hasMore,
    }
  })
}

// ─── PROJEXA-BUILD-001 U-28 part 2 (BR-407): ONE PAGE OF ONE BOQ OF ONE PROJECT, FOR THE PIPELINE ──────────────────
// The registry read get_boq_line_items (src/lib/pipeline/executor.ts) wraps this, not listBoqsPage() or getBoqPage():
// both of those also read every line of the revision for their whole-revision money figures (listBoqsPage() every line
// of the chain), and getBoqPage() checks the organisation only, not the project. This one checks that the BOQ is one
// of the project's and then reads one page of it through readBoqLineItemPageWithDb(), all in ONE transaction, so at
// most limit + 1 line rows leave the database per call. It never reads BUILD001_BOQ_KEYSET_PAGINATION: the flag
// decides the response shape of the two v1 routes, and this read always pages.

export type ProjectBoqLinePage = {
  /** The BOQ the page is from; null when the project has no BOQ. */
  boqId: string | null
  lineItems: ReturnType<typeof withComputedRate>[]
  nextCursor: string | null
  hasMore: boolean
}

/**
 * One page of the line items of one BOQ of `projectId` in `ctx.orgId`, in (boq_id, id) byte order. The BOQ is `boqId`
 * when given, else the BOQ the cursor points into, else the project's current BOQ (resolveCurrentBoq() over the
 * headers in listBoqs() order, as listBoqsPage() resolves it).
 *
 * Null when `boqId` is not a BOQ of this organisation's project; no line item has been read. A cursor that does not
 * decode, that names a BOQ other than `boqId`, or that points into a BOQ outside this project is a 400, and no line
 * item is read either. `limit` follows the routes' rule (1 to 200, default 50); a caller with a smaller ceiling applies
 * it before calling.
 */
export async function getProjectBoqLinePage(
  ctx: { orgId: string },
  projectId: string,
  options: BoqLinePageParams & { boqId?: string | null } = {}
): Promise<ProjectBoqLinePage | null> {
  const { after, limit } = parseBoqLinePageParams(options)
  const requested = options.boqId ? options.boqId : null
  if (requested && after && after.boqId !== requested) throw new ServiceError("cursor belongs to a different BOQ", 400)

  return withTenantContext({ orgId: ctx.orgId }, async (db) => {
    let selectedId = requested ?? after?.boqId ?? null
    if (selectedId === null) {
      // First page with no BOQ named: the project's current BOQ, by the one shared list order and rule.
      selectedId = resolveCurrentBoq(await findProjectBoqHeadersWithDb(db, ctx.orgId, projectId))?.id ?? null
      if (selectedId === null) return { boqId: null, lineItems: [], nextCursor: null, hasMore: false }
    } else {
      // A named BOQ (by boqId or by the cursor) is read only when it is one of this organisation's and this project's.
      const own = await db.query.constructionBoqs.findFirst({
        where: and(eq(constructionBoqs.id, selectedId), eq(constructionBoqs.orgId, ctx.orgId), eq(constructionBoqs.projectId, projectId)),
        columns: { id: true },
      })
      if (!own) {
        if (!requested) throw new ServiceError("cursor does not belong to a BOQ of this project", 400)
        return null
      }
    }
    const page = await readBoqLineItemPageWithDb(db, [selectedId], { after, limit })
    return { boqId: selectedId, lineItems: page.rows.map(withComputedRate), nextCursor: page.nextCursor, hasMore: page.hasMore }
  })
}

// R80/GAP-14: CORRECTING A BOQ'S HEADER AFTER CREATION.
//
// THE FAULT THIS CLOSES: a BOQ could be deleted (draft only, deleteBoq below)
// and every LINE could be annotated (updateLineItemBudget above), but the
// header itself was write-once. A BOQ created as "Villa 21 - Interor Fitout"
// carried that typo through its whole revision chain -- createBoqRevision()
// copies `parent.title` forward -- and the only way to fix it was to delete
// and rebuild, which is impossible the moment the BOQ leaves draft.
//
// WHAT IS EDITABLE, AND WHY IT IS ONLY THE TITLE. Every other column on
// construction_boqs is owned by something else and would corrupt real state
// if a generic header PATCH could write it:
//   * version + parentBoqId  -- THE LINEAGE. boq-lineage.ts (PROJEXA) walks
//     parentBoqId to find a chain's root and picks the "Current" revision by
//     `status === approved` then MAX(version); the Work Progress Report is
//     priced off whichever revision that resolves to. Writing either field
//     re-points the chain and silently re-prices the WPR. parentBoqId is also
//     UNIQUE (schema.ts, E-128), so a write here can break the one-parent-
//     one-child invariant the whole compare/variation story rests on.
//   * status -- owned by submitBoq/approveBoq/createBoqRevision. Setting a
//     superseded revision back to "approved" would make resolveCurrentId()
//     name a historical revision as Current.
//   * projectId -- the line items' recorded progress
//     (construction_work_progress_entries) stays on the old project; moving
//     the header alone splits a BOQ from its own site records.
//   * createdById / approvedById / approvedAt -- the approval trail.
// So: TITLE ONLY. The caller-facing allow-list is this function's own
// signature, and the route builds its input from `body.title` explicitly
// rather than spreading the request body.
//
// WHEN IT IS BLOCKED. A SUPERSEDED revision is a closed historical record:
// /scope/{id}/compare renders it as "what was agreed before" and the object
// page's own banner reads "Supersedes RevN - variation X". Renaming it after
// the fact rewrites a document a customer signed off, and the rename is
// invisible on the revision that replaced it. Both halves of "superseded" are
// checked, not just the status column: createBoqRevision() sets
// status='superseded' AND inserts a child carrying parentBoqId = this id, so
// a row with a child but a drifted status is still refused.
export async function updateBoq(ctx: { orgId: string }, boqId: string, input: { title?: string }) {
  if (input.title !== undefined && (typeof input.title !== "string" || input.title.trim() === "")) {
    throw new ServiceError("title must be a non-empty string", 400)
  }
  return withTenantContext({ orgId: ctx.orgId }, async (db) => {
    const boq = await db.query.constructionBoqs.findFirst({ where: and(eq(constructionBoqs.id, boqId), eq(constructionBoqs.orgId, ctx.orgId)) })
    if (!boq) throw new ServiceError("BOQ not found", 404)

    if (boq.status === "superseded") {
      throw new ServiceError("A superseded revision is a historical record and cannot be edited -- open the revision that replaced it", 409)
    }
    const successor = await db.query.constructionBoqs.findFirst({ where: eq(constructionBoqs.parentBoqId, boqId) })
    if (successor) {
      throw new ServiceError(`This BOQ has already been revised (revision ${successor.version}, id ${successor.id}) -- edit that revision instead`, 409)
    }

    // An empty patch is a no-op read, not a silent touch of updatedAt.
    if (input.title === undefined) return getBoqRow(db, boqId)

    await db.update(constructionBoqs)
      .set({ title: input.title.trim(), updatedAt: new Date() })
      .where(and(eq(constructionBoqs.id, boqId), eq(constructionBoqs.orgId, ctx.orgId)))
    return getBoqRow(db, boqId)
  }).then((row) => {
    bustProjectDashboardCache(ctx.orgId, row.projectId)
    return row
  })
}

// R39/R-C09 (Point 154 follow-on): sets a line item's budget/vendor overlay
// AFTER the BOQ already exists -- budgetPercentage/vendorId/vendorAmount
// were already real, live columns (Point 154, 22 Aug) with a default of 25
// and a computedBudget() read-time helper, but no write path existed to
// change them post-creation. Reuses those SAME columns -- does NOT add a
// duplicate budget_pct/vendor_amount pair (that would be the exact D-3/B-3
// drift this run is elsewhere fixing). budgetPercentage recomputes
// computedBudget on every read automatically (it's derived, never stored),
// so "override to 40% -> recomputes" needs no extra logic here at all.
// R67 lane I (WS-I items I-03 and I-05) extends this same PATCH rather than
// adding a second write path: materialAmount/manpowerAmount are C03-16's
// in-place editors and category is R-177's Category column, and all four sit
// on the same row, edited from the same BOQ table, by the same role. A second
// endpoint for them would be the drift this programme is elsewhere fixing.
// Every field stays OPTIONAL and `undefined` still means "leave alone", so a
// caller that sends only budgetPercentage behaves exactly as before. `null`
// is a real, distinct instruction meaning "clear this field".
export async function updateLineItemBudget(
  ctx: { orgId: string },
  lineItemId: string,
  input: {
    budgetPercentage?: number
    vendorId?: string | null
    vendorAmount?: number | null
    materialAmount?: number | null
    manpowerAmount?: number | null
    category?: string | null
    /**
     * G-14 (two laptops edit the same field offline): the category the caller SAW when it made its edit. Absent = no check (every older
     * caller). Present and different from what is stored now = the edit is refused with EditConflictError (409) carrying what is stored,
     * so the person can choose, instead of the later write silently replacing the earlier one.
     */
    expectedCategory?: string | null
  }
) {
  if (input.budgetPercentage !== undefined && (input.budgetPercentage < 0 || input.budgetPercentage > 100)) {
    throw new ServiceError("budgetPercentage must be between 0 and 100", 400)
  }
  // A negative material/manpower amount is never a real budget split, and
  // silently storing one would put a negative subtotal into every report that
  // groups by these columns. Rejected at the write path, the same way
  // budgetPercentage's own range is.
  for (const key of ["vendorAmount", "materialAmount", "manpowerAmount"] as const) {
    const value = input[key]
    if (value === undefined || value === null) continue
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
      throw new ServiceError(`${key} must be a non-negative number, got ${JSON.stringify(value)}`, 400)
    }
  }
  return withTenantContext({ orgId: ctx.orgId }, async (db) => {
    const existing = await db.query.constructionBoqLineItems.findFirst({ where: eq(constructionBoqLineItems.id, lineItemId) })
    if (!existing) throw new ServiceError("Line item not found", 404)
    const boq = await db.query.constructionBoqs.findFirst({ where: and(eq(constructionBoqs.id, existing.boqId), eq(constructionBoqs.orgId, ctx.orgId)) })
    if (!boq) throw new ServiceError("Line item not found", 404)
    if (input.expectedCategory !== undefined && normalizeCategory(existing.category) !== normalizeCategory(input.expectedCategory)) {
      throw new EditConflictError({ category: normalizeCategory(existing.category) })
    }

    const setValues = {
      ...(input.budgetPercentage !== undefined ? { budgetPercentage: String(input.budgetPercentage) } : {}),
      ...(input.vendorId !== undefined ? { vendorId: input.vendorId } : {}),
      ...(input.vendorAmount !== undefined ? { vendorAmount: input.vendorAmount === null ? null : String(input.vendorAmount) } : {}),
      ...(input.materialAmount !== undefined ? { materialAmount: input.materialAmount === null ? null : String(input.materialAmount) } : {}),
      ...(input.manpowerAmount !== undefined ? { manpowerAmount: input.manpowerAmount === null ? null : String(input.manpowerAmount) } : {}),
      ...(input.category !== undefined ? { category: normalizeCategory(input.category) } : {}),
    }
    // R85 Addendum 3 v4 Phase 2 fallout (2026-09-13): the PATCH route calls
    // this function UNCONDITIONALLY, even when the caller only sent one of
    // the grid's own dual-view money fields (qtyProject/rateProject/
    // qtyContract/rateContract) and none of THIS function's own six fields
    // -- e.g. BoqDualViewGrid.tsx's commitCell() sends a single field per
    // request, `{ [field]: value }`. When none of the six are present,
    // `setValues` is `{}`, and drizzle-orm's real postgres.js driver throws
    // "No values to set" for an empty `.set()` (confirmed via a real Env-1
    // CI run: "v1 construction BOQ line-item update error: Error: No values
    // to set", at `es.set` inside this file's own compiled chunk) -- NOT a
    // ServiceError, so the route's catch falls through to its generic 500,
    // and the caller's real edit (money-field or otherwise) never reaches
    // updateLineItemMoneyFields() at all. The mocked unit test in
    // construction-boq-service.money-fields-write.test.ts never caught this
    // because its fake db's `.set()` accepts anything unconditionally --
    // this codebase's own established fix for "an empty patch" is a no-op
    // READ, not a write (see updateBoq() above, same file: "An empty patch
    // is a no-op read, not a silent touch of updatedAt").
    if (Object.keys(setValues).length === 0) {
      return withComputedRate(existing)
    }

    // The compare-and-set is repeated IN the update, so another writer between the read above and this write cannot slip through.
    const expected = input.expectedCategory === undefined ? undefined : normalizeCategory(input.expectedCategory)
    const sameAsExpected = expected === undefined ? undefined : expected === null ? isNull(constructionBoqLineItems.category) : eq(constructionBoqLineItems.category, expected)
    const [updated] = await db.update(constructionBoqLineItems).set(setValues)
      .where(and(eq(constructionBoqLineItems.id, lineItemId), sameAsExpected)).returning()
    if (!updated) {
      const now = await db.query.constructionBoqLineItems.findFirst({ where: eq(constructionBoqLineItems.id, lineItemId) })
      throw new EditConflictError({ category: normalizeCategory(now?.category) })
    }
    return withComputedRate(updated)
  })
}

/** 409: the contract side is locked by a baseline that carries figures. Carries what the screen needs to guide the person to a revision. */
export class ContractSideLockedError extends ServiceError {
  constructor(public readonly boqId: string, public readonly baselineVersion: number, confirmedAt: Date) {
    super(
      `Contract values are locked by baseline v${baselineVersion} (confirmed ${confirmedAt.toISOString()}). To change them, create a revision of this BOQ and confirm a baseline there.`,
      409
    )
    this.code = "CONTRACT_SIDE_LOCKED"
  }
}

/** 409: the field was changed by someone else since the caller read it. `current` is what is stored now, for the person to choose from. */
export class EditConflictError extends ServiceError {
  constructor(public readonly current: { category: string | null }) {
    super("This line was changed by someone else since you started editing it.", 409)
    this.code = "EDIT_CONFLICT"
  }
}

// R85 Addendum 3 v4, Phase 2 (gates 2-01/2-02/2-04) -- the grid's own write
// path. qtyProject/rateProject/qtyContract/rateContract had a READ path
// (withComputedRate, above) since the Phase 3 merge but no WRITE path
// anywhere in this codebase until now -- a grid that cannot save an edited
// cell is not a grid. Validation mirrors boq-dual-view-service.ts's
// validateBoqCellEdit exactly (2-04: negative qty refused, negative rate
// warned-not-refused since a credit line is legitimate, non-numeric
// refused) so the server can never accept what the UI itself would refuse,
// even from a caller that bypasses the grid entirely.
//
// 2-02: CONTRACT-SIDE COLUMNS LOCKED AFTER CONFIRMATION. "Confirmation" is
// Phase 3/E2's own event -- a BOQ has at least one row in boq_baseline.
// Locked means the write is REFUSED with a real, specific reason (2-02:
// "Locked means the cell REFUSES the edit and EXPLAINS WHY, not that it is
// hidden") -- a 409, never a silent no-op and never a field merely disabled
// client-side with no server-side backstop. PROJECT-SIDE columns
// (qtyProject/rateProject) are NEVER locked by this check (A8: "PROJECT
// SIDE the firm's OWN numbers. Freely editable. Every change captured. NO
// evidence required.") -- this function does not even look at baseline
// state unless the CALLER is trying to touch qtyContract/rateContract.
export async function updateLineItemMoneyFields(
  ctx: { orgId: string },
  lineItemId: string,
  input: { qtyProject?: number | null; rateProject?: number | null; qtyContract?: number | null; rateContract?: number | null }
) {
  const rawFieldFor = { qtyProject: "qty", rateProject: "rate", qtyContract: "qty", rateContract: "rate" } as const
  for (const key of ["qtyProject", "rateProject", "qtyContract", "rateContract"] as const) {
    const value = input[key]
    if (value === undefined) continue
    const check = validateBoqCellEdit(rawFieldFor[key], value === null ? "" : String(value))
    if (!check.valid && check.refused) {
      throw new ServiceError(`${key}: ${check.reason}`, 400)
    }
  }

  return withTenantContext({ orgId: ctx.orgId }, async (db) => {
    const existing = await db.query.constructionBoqLineItems.findFirst({ where: eq(constructionBoqLineItems.id, lineItemId) })
    if (!existing) throw new ServiceError("Line item not found", 404)
    const boq = await db.query.constructionBoqs.findFirst({ where: and(eq(constructionBoqs.id, existing.boqId), eq(constructionBoqs.orgId, ctx.orgId)) })
    if (!boq) throw new ServiceError("Line item not found", 404)

    const editingContractSide = input.qtyContract !== undefined || input.rateContract !== undefined
    if (editingContractSide) {
      const baselines = await listBaselineVersionsWithDb(db, boq.id)
      // R-100: only a baseline WITH figures (cost AND contract side priced, the same rule as the first-baseline
      // pick in boq-analysis-service, PR #2179) locks the contract side. A baseline taken before the contract side
      // was entered carries nothing to protect, and locking on it left the person with no way to ever enter it.
      const locking = latestBaselineWithFigures(baselines)
      if (locking) {
        throw new ContractSideLockedError(boq.id, locking.version, locking.confirmedAt)
      }
    }

    const [updated] = await db.update(constructionBoqLineItems).set({
      ...(input.qtyProject !== undefined ? { qtyProject: input.qtyProject === null ? null : String(input.qtyProject) } : {}),
      ...(input.rateProject !== undefined ? { rateProject: input.rateProject === null ? null : String(input.rateProject) } : {}),
      ...(input.qtyContract !== undefined ? { qtyContract: input.qtyContract === null ? null : String(input.qtyContract) } : {}),
      ...(input.rateContract !== undefined ? { rateContract: input.rateContract === null ? null : String(input.rateContract) } : {}),
    }).where(eq(constructionBoqLineItems.id, lineItemId)).returning()
    return withComputedRate(updated)
  })
}

/**
 * lf-b5-ai-crud (owner order 2026-10-02, R7) -- a line's DESCRIPTION and UNIT, which nothing could edit (updateLineItemMoneyFields edits
 * the money side only, and quantity, rate and amount are never touched here). The conservative rule, chosen here and written into
 * ai-os/AI_CRUD_COVERAGE.md for the owner to veto: only while the BOQ is a DRAFT and has never been confirmed (no baseline version). A
 * submitted, approved or superseded BOQ, or one whose contract side was confirmed, is real scope that the client may have seen, and is
 * changed by a revision (create_boq_revision), never by an edit in place (409). Text is trimmed: a description up to 2,000 characters,
 * a unit up to 40; neither may be blank (both columns are NOT NULL).
 */
export async function updateLineItemDetails(
  ctx: { orgId: string },
  lineItemId: string,
  input: { description?: string; unit?: string }
) {
  const set: { description?: string; unit?: string } = {}
  if (input.description !== undefined) {
    const d = input.description.trim()
    if (!d) throw new ServiceError("description cannot be empty", 400)
    if (d.length > 2000) throw new ServiceError("description must be 2,000 characters or fewer", 400)
    set.description = d
  }
  if (input.unit !== undefined) {
    const u = input.unit.trim()
    if (!u) throw new ServiceError("unit cannot be empty", 400)
    if (u.length > 40) throw new ServiceError("unit must be 40 characters or fewer", 400)
    set.unit = u
  }
  if (Object.keys(set).length === 0) throw new ServiceError("Nothing to change", 400)

  return withTenantContext({ orgId: ctx.orgId }, async (db) => {
    const existing = await db.query.constructionBoqLineItems.findFirst({ where: eq(constructionBoqLineItems.id, lineItemId) })
    if (!existing) throw new ServiceError("Line item not found", 404)
    const boq = await db.query.constructionBoqs.findFirst({ where: and(eq(constructionBoqs.id, existing.boqId), eq(constructionBoqs.orgId, ctx.orgId)) })
    if (!boq) throw new ServiceError("Line item not found", 404)
    if (boq.status !== "draft") throw new ServiceError(`A line of a ${boq.status} BOQ cannot be edited -- make a revision instead`, 409)
    const baselines = await listBaselineVersionsWithDb(db, boq.id)
    if (baselines.length > 0) throw new ServiceError("This BOQ was confirmed -- its lines cannot be edited in place; make a revision instead", 409)
    const [updated] = await db.update(constructionBoqLineItems).set(set).where(eq(constructionBoqLineItems.id, lineItemId)).returning()
    return withComputedRate(updated)
  })
}

/**
 * BUILD-002 WP-04: two optional steps that run INSIDE createBoq's own transaction, so a caller that
 * needs to record something with the BOQ (a retry key) commits or rolls back with it. Neither is
 * used by the routes.
 */
export type CreateBoqHooks = {
  /** Runs first, after the project is known. A non-null BOQ id short-circuits: that BOQ is returned and nothing is written. */
  findExisting?: (db: TenantDb) => Promise<string | null>
  /** Runs last, with the new BOQ's id. A throw rolls the BOQ back with it. */
  afterCreate?: (db: TenantDb, boqId: string) => Promise<void>
}

export async function createBoq(ctx: BoqContext, input: BoqInput, hooks?: CreateBoqHooks) {
  const title = input.title?.trim()
  if (!title) throw new ServiceError("title is required", 400)
  if (!input.projectId) throw new ServiceError("projectId is required", 400)
  // Before the transaction: a malformed body should never open one.
  validateBoqBodyShape(input)
  validateLineItemInputs(input.lineItems || [])

  return withTenantContext({ orgId: ctx.orgId, userId: ctx.userId }, async (db) => {
    const project = await db.query.projects.findFirst({ where: and(eq(projects.id, input.projectId), eq(projects.orgId, ctx.orgId)) })
    if (!project) throw new ServiceError("Project not found", 404)

    const existingId = hooks?.findExisting ? await hooks.findExisting(db) : null
    if (existingId) return getBoqRow(db, existingId)

    // 2026-10-20 (Sumeet UI audit, defect 3): a create that outlives PROJEXA's wait is retried by the user and stored a second
    // identical BOQ. Same org + project + title + creating user inside the last 2 minutes, where that BOQ is STILL a draft, is not
    // a revision, and holds exactly as many lines as this request, IS the same create: the original is returned. Any difference
    // (another status, another line count) means the content moved on, so a new BOQ is made. See create-dedupe.ts.
    const requestedLines = (input.lineItems || []).length
    await lockCreateDedupeKey(db, ["boq", ctx.orgId, input.projectId, ctx.userId, title])
    const [recent] = await db.select().from(constructionBoqs)
      .where(and(
        eq(constructionBoqs.orgId, ctx.orgId),
        eq(constructionBoqs.projectId, input.projectId),
        eq(constructionBoqs.title, title),
        eq(constructionBoqs.createdById, ctx.userId),
        eq(constructionBoqs.status, "draft"),
        isNull(constructionBoqs.parentBoqId),
        createdWithinDedupeWindow(constructionBoqs.createdAt),
      ))
      .orderBy(sql`${constructionBoqs.createdAt} desc`)
      .limit(1)
    if (recent) {
      // Ids rather than count(): this branch only runs for a probable retry, and it keeps the read a plain select.
      const savedLines = await db.select({ id: constructionBoqLineItems.id }).from(constructionBoqLineItems)
        .where(eq(constructionBoqLineItems.boqId, recent.id))
      if (savedLines.length === requestedLines) return getBoqRow(db, recent.id)
    }

    const [boq] = await db.insert(constructionBoqs).values({
      orgId: ctx.orgId, projectId: input.projectId, version: 1, title, createdById: ctx.userId,
    }).returning()

    const lineItems = input.lineItems || []
    await insertLineItems(db, ctx.orgId, boq.id, lineItems)
    await assertLineItemsPersisted(db, boq.id, lineItems.length)
    if (hooks?.afterCreate) await hooks.afterCreate(db, boq.id)
    return getBoqRow(db, boq.id)
  }).then((row) => {
    bustProjectDashboardCache(ctx.orgId, row.projectId)
    return row
  })
}

async function getBoqRow(db: TenantDb, boqId: string) {
  const boq = await db.query.constructionBoqs.findFirst({ where: eq(constructionBoqs.id, boqId) })
  // R53 / R46M13_TC10_01: `{ ...undefined }` is legal JavaScript, so without
  // this guard a read that found nothing returned a 201 whose body carried
  // no id and an empty lineItems array -- indistinguishable, to a caller,
  // from a BOQ that was created and simply had no lines. getBoq() has always
  // thrown 404 in this situation; this path silently did not.
  if (!boq) throw new ServiceError("BOQ not found after write -- nothing was saved", 500)
  const lineItems = await db.query.constructionBoqLineItems.findMany({ where: eq(constructionBoqLineItems.boqId, boqId) })
  return {
    ...boq,
    lineItems: lineItems.map(withComputedRate),
    moneyView: rollUpRootLines(lineItems),
    costCoverage: computeCostCoverage(lineItems),
  }
}

export async function createBoqRevision(
  ctx: BoqContext,
  parentBoqId: string,
  input: {
    title?: string
    lineItems?: BoqLineItemInput[]
    allowScopeReductionOverride?: boolean
    /**
     * R-98 fix (2026-09-19, Owner-authorized): the real, additive link this
     * revision resulted from an approved Change Order's extra scope --
     * constructionChangeOrders.boqRevisionId (schema.ts ~11920) exists
     * specifically for this and was never populated by any write path
     * before now. Optional and additive: a revision created without one
     * (the normal case -- most revisions have no change order behind them)
     * behaves exactly as before. Only an ALREADY-APPROVED change order may
     * be linked (a draft/pending one has no confirmed scope to carry
     * forward yet), and each change order may only ever be linked once (its
     * own column has no unique constraint, but re-linking a second revision
     * to the same change order would make "which BOQ change resulted from
     * this CO" ambiguous, which is exactly what this column exists to make
     * unambiguous).
     */
    sourceChangeOrderId?: string
  }
) {
  return withTenantContext({ orgId: ctx.orgId, userId: ctx.userId }, async (db) => {
    const parent = await db.query.constructionBoqs.findFirst({ where: and(eq(constructionBoqs.id, parentBoqId), eq(constructionBoqs.orgId, ctx.orgId)) })
    if (!parent) throw new ServiceError("Parent BOQ not found", 404)

    // R-98: validated BEFORE any of this revision's own work, so a bad
    // sourceChangeOrderId fails fast with a clear 404/400/409 rather than
    // after line items have already been inserted.
    let sourceChangeOrder: typeof constructionChangeOrders.$inferSelect | undefined
    if (input.sourceChangeOrderId) {
      sourceChangeOrder = await db.query.constructionChangeOrders.findFirst({
        where: and(eq(constructionChangeOrders.id, input.sourceChangeOrderId), eq(constructionChangeOrders.orgId, ctx.orgId)),
      })
      if (!sourceChangeOrder) throw new ServiceError("Change order not found", 404)
      if (sourceChangeOrder.status !== "approved") {
        throw new ServiceError(`Only an approved change order can be linked to a BOQ revision -- this one is "${sourceChangeOrder.status}"`, 400)
      }
      if (sourceChangeOrder.boqRevisionId) {
        throw new ServiceError(`Change Order #${sourceChangeOrder.number} is already linked to a BOQ revision (${sourceChangeOrder.boqRevisionId})`, 409)
      }
    }

    // E-128 (real bug, found while investigating duplicate (project_id,
    // version) rows): nothing previously stopped this function from being
    // called twice for the same parent -- a double-submit or a retried
    // request would each read the SAME parent.version and both insert
    // version = parent.version + 1, giving one parent two sibling children
    // that collide on version (verified live: parent n1aowsmdxp0xim4zb394zxb2
    // had exactly this happen, 13 seconds apart). A revision chain's version
    // numbers only mean anything if each parent supersedes into at most one
    // child, so that -- not project-wide version uniqueness, which would
    // wrongly reject the legitimate "two independent, non-chained BOQs both
    // start at version 1" case documented on schema.ts's parentBoqId column
    // -- is the real invariant. The DB now also enforces this at the layer
    // that actually matters (parentBoqId UNIQUE) so a race loses to a clean
    // constraint violation even if this check and the constraint-add race
    // each other; this check exists so the common (non-racing) case gets a
    // real 409 instead of a raw postgres unique-violation bubbling up.
    const existingChild = await db.query.constructionBoqs.findFirst({ where: eq(constructionBoqs.parentBoqId, parent.id) })
    if (existingChild) {
      throw new ServiceError(`This BOQ has already been revised (revision ${existingChild.version}, id ${existingChild.id}) -- create a new revision from that one instead.`, 409)
    }

    const previousItems = await db.query.constructionBoqLineItems.findMany({ where: eq(constructionBoqLineItems.boqId, parent.id) })

    // Phase 2 (walk finding, 2026-12-08): the manual contract override lives on the
    // BOQ header and was silently dropped when a revision was created, so a UI
    // revision showed the rollup total instead of the agreed figure. Carry the
    // whole override set forward; applyContractOverride() remains the only writer.
    const [boq] = await db.insert(constructionBoqs).values({
      orgId: ctx.orgId, projectId: parent.projectId, version: parent.version + 1,
      parentBoqId: parent.id, title: input.title?.trim() || parent.title, createdById: ctx.userId,
      contractValueOverride: parent.contractValueOverride, overrideActorId: parent.overrideActorId,
      overrideAt: parent.overrideAt, overrideReason: parent.overrideReason, evidenceArtefactRef: parent.evidenceArtefactRef,
    }).returning()

    // R44 seq3 fix (real defect, found while building the COMPARE archetype):
    // this used to default a missing `lineItems` to `[]`, so "create a
    // revision" silently created an EMPTY one unless the caller happened to
    // re-submit all previous items itself -- the opposite of "create WITH
    // REFERENCE" (M31: "the single biggest typing saver in an ERP"). Only an
    // *explicit* `input.lineItems` (including an explicit `[]`, a genuine
    // "start this revision empty" caller intent) overrides the copy-forward
    // default; `undefined` now means "copy every parent line item forward
    // unchanged," matching the create-with-reference contract the TIMELINE/
    // COMPARE archetypes' test oracle requires.
    const itemCodeById = new Map(previousItems.filter((i) => i.itemCode).map((i) => [i.id, i.itemCode!]))
    const lineItems = input.lineItems ?? previousItems.map((row) => toLineItemInput(row, itemCodeById))

    validateLineItemInputs(lineItems)
    await insertLineItems(db, ctx.orgId, boq.id, lineItems)
    await assertLineItemsPersisted(db, boq.id, lineItems.length)

    // Owner directive: a negative variation (removing/reducing a line item)
    // must be blocked -- not just warned about -- when that item's linked
    // activity has recorded completed progress. Runs inside this same
    // transaction, so a block here rolls back the whole revision (including
    // the row just inserted above), not just the violating line items.
    const currentItems = await db.query.constructionBoqLineItems.findMany({ where: eq(constructionBoqLineItems.boqId, boq.id) })
    const { removed, changed } = diffLineItems(previousItems, currentItems)
    // R36 fix (real bug, found while verifying R-23): a revision always
    // inserts BRAND NEW line item rows, so `changed[i].current.id` never
    // matches any existing progress entry's boq_line_item_id -- those were
    // recorded against the PREVIOUS row. Load progress keyed by the
    // PREVIOUS id (where it actually lives), then re-key each changed
    // item's result onto its CURRENT id, since findScopeReductionViolations
    // looks progress up by change.current.id. Removed items are unaffected
    // (their "id" IS the previous/only id, already correct).
    const progressByPreviousId = await loadLatestProgressDetailByLineItem(db, ctx.orgId, [...removed, ...changed.map((c) => c.previous)])
    const progressDetailByLineItem = new Map(progressByPreviousId)
    for (const c of changed) {
      const progress = progressByPreviousId.get(c.previous.id)
      if (progress !== undefined) progressDetailByLineItem.set(c.current.id, progress)
    }
    const progressByLineItem = new Map([...progressDetailByLineItem].map(([id, p]) => [id, p.percentComplete]))
    const violations = findScopeReductionViolations({ removed, changed }, progressByLineItem)
    if (violations.length > 0 && !input.allowScopeReductionOverride) {
      // R67 D-27: the same block, now carrying the violating lines as
      // STRUCTURED rows as well as inside the sentence, so the revise screen
      // can render "R60SK-A - 12 m2 recorded on 28 Aug 2026" in a table above
      // the override instead of printing a paragraph.
      throw new ScopeReductionError(
        `Scope reduction blocked -- this revision would remove or reduce work already completed on site: ${violations.join("; ")}. ` +
          `To go ahead anyway, choose "Apply anyway - override" (API callers: allowScopeReductionOverride: true).`,
        buildScopeReductionConflicts({ removed, changed }, progressDetailByLineItem)
      )
    }

    await db.update(constructionBoqs).set({ status: "superseded", updatedAt: new Date() }).where(eq(constructionBoqs.id, parent.id))

    // R-98: the real link, set inside the SAME transaction as the revision
    // itself -- an error after this point rolls the link back along with
    // everything else, so a Change Order can never end up pointing at a
    // revision that failed to fully persist.
    if (sourceChangeOrder) {
      await db.update(constructionChangeOrders).set({ boqRevisionId: boq.id }).where(eq(constructionChangeOrders.id, sourceChangeOrder.id))
    }

    return getBoqRow(db, boq.id)
  }).then((row) => {
    bustProjectDashboardCache(ctx.orgId, row.projectId)
    return row
  })
}

export type BoqLineItemRow = typeof constructionBoqLineItems.$inferSelect

export type ChangedLineItem = {
  key: string
  previous: BoqLineItemRow
  current: BoqLineItemRow
  quantityChange: number
  rateChange: number
  breakdownPercentageChange: number
  netVariation: number
  isSubItem: boolean
}

export type BoqComparison = {
  added: BoqLineItemRow[]
  removed: BoqLineItemRow[]
  changed: ChangedLineItem[]
  warnings: string[]
  totalVariation: number
}

function lineItemKey(item: BoqLineItemRow) {
  return item.itemCode || item.description
}

// A line that was saved with no item code reaches the revise form with an
// invented one, `_row_<id>` (PROJEXA boq-helpers toDrafts, this app's scope page
// toDraft; the id is a cuid, so it never contains `_`, and a de-dup suffix such
// as `_x` or `_1` may follow). The revision then stores that invented code, so
// diffing by `itemCode || description` saw the OLD row (no code, key = its
// description) as REMOVED and the NEW row (key = `_row_<id>`) as ADDED. A revision
// that changed nothing therefore read as "removes the whole line", and was hard-
// blocked whenever the line had progress. The invented code names the previous
// row it came from, so resolve it back to that row's own key.

function currentLineItemKey(item: BoqLineItemRow, previousById: Map<string, BoqLineItemRow>) {
  const match = item.itemCode ? SYNTHETIC_ROW_CODE.exec(item.itemCode) : null
  if (match) {
    const previous = previousById.get(match[1])
    // Only a previous row that really had no code of its own can have been the source of an invented one.
    if (previous && !previous.itemCode) return lineItemKey(previous)
  }
  return lineItemKey(item)
}

/**
 * Sum of every real amount change between two revisions: added items' full
 * amount, minus removed items' full amount, plus/minus each changed item's
 * netVariation. Matches this codebase's "compute at read time, don't store
 * a denormalized total" convention (see the file-header comment) -- this is
 * the running total variation value the Owner asked for, derived rather
 * than persisted.
 */
export function computeTotalVariation(diff: { added: BoqLineItemRow[]; removed: BoqLineItemRow[]; changed: ChangedLineItem[] }): number {
  const addedTotal = diff.added.reduce((sum, i) => sum + Number(i.amount), 0)
  const removedTotal = diff.removed.reduce((sum, i) => sum + Number(i.amount), 0)
  const changedTotal = diff.changed.reduce((sum, c) => sum + c.netVariation, 0)
  return addedTotal - removedTotal + changedTotal
}

/**
 * Pure helper (no DB access, independently unit-testable) behind both the
 * soft warnings compareBoq() returns and the hard block createBoqRevision()
 * enforces -- kept as one function so the two can never disagree about what
 * counts as a violation. A violation is: a removed line item, or a changed
 * line item with a negative netVariation, that the resolver found ANY
 * recorded completed progress for (percentComplete > 0). R12 point 7
 * (Option B): progressByLineItem is keyed by the line item's OWN id, not
 * activityId -- produced by resolveProgressByLineItem()/
 * loadLatestProgressByLineItem() below, which already resolved
 * boq_line_item_id vs. activity_id per item. This function no longer knows
 * or cares which link resolved it; it just holds each item's MOST RECENT
 * percentComplete.
 */
export function findScopeReductionViolations(
  diff: { removed: BoqLineItemRow[]; changed: ChangedLineItem[] },
  progressByLineItem: Map<string, number>
): string[] {
  const violations: string[] = []

  for (const item of diff.removed) {
    const pct = progressByLineItem.get(item.id)
    if (pct && pct > 0) {
      violations.push(`"${item.description}" is ${pct}% complete on site and would be removed entirely`)
    }
  }

  for (const change of diff.changed) {
    if (change.netVariation >= 0) continue
    const pct = progressByLineItem.get(change.current.id)
    if (pct && pct > 0) {
      violations.push(`"${change.current.description}" is ${pct}% complete on site -- this revision reduces its scope by ${Math.abs(change.netVariation)}`)
    }
  }

  return violations
}

/**
 * Pure merge step of the R12 point 7 (Option B) resolver -- factored out
 * from loadLatestProgressByLineItem() below purely so it's independently
 * unit-testable without a live DB (same "don't touch withTenantContext/a
 * live DB from a .test.ts file" convention as computeHierarchicalAmount/
 * diffLineItems in this same file). `byLineItemId`/`byActivityId` are
 * already-fetched "most recent percentComplete per key" maps; this
 * function only decides, per item, which key wins. boq_line_item_id
 * (direct link) ALWAYS wins over activity_id (fallback) when both would
 * resolve to a value for the same item -- "IF boq_line_item_id is set THEN
 * it wins" is the point's own explicit rule, not just "prefer whichever
 * came first."
 */
export function resolveProgressByLineItem(
  items: BoqLineItemRow[],
  byLineItemId: Map<string, number>,
  byActivityId: Map<string, number>
): Map<string, number> {
  return resolveByLineItem(items, byLineItemId, byActivityId)
}

/**
 * R67 D-27: the same resolution rule, carrying the WHOLE most-recent progress
 * entry rather than only its percentage -- because "R60SK-A - 12 m2 recorded on
 * 28 Aug 2026" needs the quantity and the date as well. Generic so the two
 * cannot drift: resolveProgressByLineItem above is this function at T = number.
 */
export type LineItemProgress = { percentComplete: number; quantityDone: number; entryDate: string }

function resolveByLineItem<T>(items: BoqLineItemRow[], byLineItemId: Map<string, T>, byActivityId: Map<string, T>): Map<string, T> {
  const resolved = new Map<string, T>()
  for (const item of items) {
    if (byLineItemId.has(item.id)) { resolved.set(item.id, byLineItemId.get(item.id)!); continue }
    if (item.activityId && byActivityId.has(item.activityId)) resolved.set(item.id, byActivityId.get(item.activityId)!)
  }
  return resolved
}

export function resolveProgressDetailByLineItem(
  items: BoqLineItemRow[],
  byLineItemId: Map<string, LineItemProgress>,
  byActivityId: Map<string, LineItemProgress>
): Map<string, LineItemProgress> {
  return resolveByLineItem(items, byLineItemId, byActivityId)
}

/**
 * R67 D-27 (R-068). The 409 this service already threw named the violating
 * lines only inside a prose sentence -- '"Blockwork" is 40% complete on site
 * and would be removed entirely' -- which a UI can print but cannot render as a
 * table, sort, count, or link to the line. This turns the SAME violations into
 * structured rows carrying what a site engineer needs to judge the override:
 * the item code, the quantity actually recorded, its unit, and when it was last
 * recorded.
 *
 * Pure and DB-free, sharing findScopeReductionViolations' own rule for what
 * counts as a violation (a removed line, or a changed line whose netVariation
 * is negative, that has ANY recorded progress) so the block and the table can
 * never disagree about which lines they are talking about.
 */
export type ScopeReductionConflict = {
  itemCode: string | null
  description: string
  recordedQty: number
  unit: string
  lastRecordedAt: string
}

export function buildScopeReductionConflicts(
  diff: { removed: BoqLineItemRow[]; changed: ChangedLineItem[] },
  progressByLineItem: Map<string, LineItemProgress>
): ScopeReductionConflict[] {
  const conflicts: ScopeReductionConflict[] = []
  const push = (item: BoqLineItemRow, progress: LineItemProgress | undefined) => {
    if (!progress || !(progress.percentComplete > 0)) return
    conflicts.push({
      itemCode: item.itemCode,
      description: item.description,
      recordedQty: progress.quantityDone,
      unit: item.unit,
      lastRecordedAt: progress.entryDate,
    })
  }

  for (const item of diff.removed) push(item, progressByLineItem.get(item.id))
  for (const change of diff.changed) {
    if (change.netVariation >= 0) continue
    push(change.current, progressByLineItem.get(change.current.id))
  }
  return conflicts
}

/**
 * R67 D-27: the 409 createBoqRevision raises when a revision would reduce or
 * remove scope already completed on site. A ServiceError, so every existing
 * `catch (error instanceof ServiceError)` in the route layer keeps working
 * unchanged and still answers 409 with this message; a route that WANTS the
 * structured rows checks for this subclass and adds `conflicts` to the body.
 */
export class ScopeReductionError extends ServiceError {
  constructor(message: string, public readonly conflicts: ScopeReductionConflict[]) {
    super(message, 409)
  }
}

/**
 * R12 point 7 (Option B): most-recent percentComplete per BOQ line item, for
 * every item in `items` -- keyed by lineItem.id, not activityId, because
 * progress belongs to a BOQ line, not to an activity (activity is a
 * project-management concept; this table is shared by every VERIDIAN
 * product). Resolves boq_line_item_id FIRST (the direct link); falls back
 * to activity_id ONLY when no boq_line_item_id-linked entry exists for that
 * item, so every pre-R12 (legacy, activity-only) progress entry keeps being
 * found unchanged. ONE resolver -- both the 409 scope-reduction guard below
 * and compareBoq()'s warnings call this same function (arch rule AR-01), so
 * a third link type later is a one-place change here, not a sweep of every
 * caller. The DB-touching half of the scope-reduction guard, kept separate
 * from the pure merge/violation logic above.
 */
export async function loadLatestProgressByLineItem(db: TenantDb, orgId: string, items: BoqLineItemRow[]): Promise<Map<string, number>> {
  const detail = await loadLatestProgressDetailByLineItem(db, orgId, items)
  return new Map([...detail].map(([id, p]) => [id, p.percentComplete]))
}

/**
 * R67 D-27: the DB half of the conflict table -- the same read
 * loadLatestProgressByLineItem has always done, keeping the WHOLE most-recent
 * entry (percentage, quantity done, date) instead of discarding all but the
 * percentage. loadLatestProgressByLineItem above is now a projection of this,
 * so there is still exactly ONE query and one resolution rule (arch rule AR-01).
 */
export async function loadLatestProgressDetailByLineItem(db: TenantDb, orgId: string, items: BoqLineItemRow[]): Promise<Map<string, LineItemProgress>> {
  const lineItemIds = items.map((i) => i.id)
  const activityIds = [...new Set(items.map((i) => i.activityId).filter((id): id is string => !!id))]

  const conditions: SQL[] = []
  if (lineItemIds.length > 0) conditions.push(inArray(constructionWorkProgressEntries.boqLineItemId, lineItemIds))
  if (activityIds.length > 0) conditions.push(inArray(constructionWorkProgressEntries.activityId, activityIds))
  if (conditions.length === 0) return new Map()

  const rows = await db.query.constructionWorkProgressEntries.findMany({
    where: and(eq(constructionWorkProgressEntries.orgId, orgId), or(...conditions)),
    orderBy: (t, { desc }) => desc(t.entryDate),
  })

  // Most-recent entry per direct link (boq_line_item_id) and per fallback
  // link (activity_id) -- kept as two separate maps because a single row
  // can satisfy either lookup and "most recent" is per-key, not per-row.
  const byLineItemId = new Map<string, LineItemProgress>()
  const byActivityId = new Map<string, LineItemProgress>()
  const toProgress = (row: typeof rows[number]): LineItemProgress => ({
    percentComplete: Number(row.percentComplete),
    quantityDone: Number(row.quantityDone),
    entryDate: String(row.entryDate),
  })
  for (const row of rows) {
    if (row.boqLineItemId && !byLineItemId.has(row.boqLineItemId)) byLineItemId.set(row.boqLineItemId, toProgress(row))
    if (row.activityId && !byActivityId.has(row.activityId)) byActivityId.set(row.activityId, toProgress(row))
  }

  return resolveProgressDetailByLineItem(items, byLineItemId, byActivityId)
}

/**
 * Pure diff between two revisions' line items, no DB access -- independently
 * unit-testable (matching this repo's convention, e.g. esignature-service.ts's
 * extracted transition helpers). Hierarchy-aware: `changed` also flags a
 * breakdownPercentage-only edit (qty/rate unchanged but a sub-task's slice of
 * the main item moved), and `isSubItem` lets a caller distinguish a main-item
 * change from a sub-task change without a second lookup.
 */
export function diffLineItems(previousItems: BoqLineItemRow[], currentItems: BoqLineItemRow[]): { added: BoqLineItemRow[]; removed: BoqLineItemRow[]; changed: ChangedLineItem[] } {
  const previousById = new Map(previousItems.map((i) => [i.id, i]))
  const previousByKey = new Map(previousItems.map((i) => [lineItemKey(i), i]))
  const currentByKey = new Map(currentItems.map((i) => [currentLineItemKey(i, previousById), i]))

  const added = currentItems.filter((i) => !previousByKey.has(currentLineItemKey(i, previousById)))
  const removed = previousItems.filter((i) => !currentByKey.has(lineItemKey(i)))
  const changed: ChangedLineItem[] = []

  for (const [key, curr] of currentByKey) {
    const prev = previousByKey.get(key)
    if (!prev) continue
    const quantityChange = Number(curr.quantity) - Number(prev.quantity)
    const rateChange = Number(curr.rate) - Number(prev.rate)
    const breakdownPercentageChange = Number(curr.breakdownPercentage ?? 0) - Number(prev.breakdownPercentage ?? 0)
    if (quantityChange !== 0 || rateChange !== 0 || breakdownPercentageChange !== 0) {
      const netVariation = Number(curr.amount) - Number(prev.amount)
      changed.push({ key, previous: prev, current: curr, quantityChange, rateChange, breakdownPercentageChange, netVariation, isSubItem: curr.parentLineItemId !== null })
    }
  }

  return { added, removed, changed }
}

/**
 * Compares `boqId` against another revision -- `options.against`, when given
 * any BOQ id in the same project (Rev0 vs Rev3, not just adjacent
 * revisions -- the "compare various versions" requirement), or `boqId`'s own
 * immediate parent otherwise (the original adjacent-revision behavior,
 * unchanged for every existing caller). Diff key is itemCode when present,
 * else description. `warnings` reuses the same findScopeReductionViolations
 * helper createBoqRevision() enforces as a hard block, so a comparison's
 * warnings and what actually gets blocked at creation time never drift apart.
 */
export async function compareBoq(ctx: { orgId: string }, boqId: string, options: { against?: string } = {}): Promise<BoqComparison> {
  return withTenantContext({ orgId: ctx.orgId }, async (db) => {
    const current = await db.query.constructionBoqs.findFirst({ where: and(eq(constructionBoqs.id, boqId), eq(constructionBoqs.orgId, ctx.orgId)) })
    if (!current) throw new ServiceError("BOQ not found", 404)

    const againstBoqId = options.against ?? current.parentBoqId
    if (!againstBoqId) throw new ServiceError("This BOQ has no previous revision to compare against", 400)

    const against = await db.query.constructionBoqs.findFirst({ where: and(eq(constructionBoqs.id, againstBoqId), eq(constructionBoqs.orgId, ctx.orgId)) })
    if (!against) throw new ServiceError("BOQ to compare against was not found", 404)
    if (against.projectId !== current.projectId) throw new ServiceError("Cannot compare BOQ revisions from different projects", 400)

    const currentItems = await db.query.constructionBoqLineItems.findMany({ where: eq(constructionBoqLineItems.boqId, current.id) })
    const previousItems = await db.query.constructionBoqLineItems.findMany({ where: eq(constructionBoqLineItems.boqId, against.id) })

    const { added, removed, changed } = diffLineItems(previousItems, currentItems)
    // R36 fix: same bug as createBoqRevision (progress lives on the
    // PREVIOUS line item's id, not the CURRENT/new one) -- see the comment
    // there. Kept in sync deliberately so compareBoq()'s warnings and
    // createBoqRevision()'s hard block can never disagree about what counts
    // as a violation (this file's own docstring on findScopeReductionViolations).
    const progressByPreviousId = await loadLatestProgressByLineItem(db, ctx.orgId, [...removed, ...changed.map((c) => c.previous)])
    const progressByLineItem = new Map(progressByPreviousId)
    for (const c of changed) {
      const pct = progressByPreviousId.get(c.previous.id)
      if (pct !== undefined) progressByLineItem.set(c.current.id, pct)
    }
    const warnings = findScopeReductionViolations({ removed, changed }, progressByLineItem)
    const totalVariation = computeTotalVariation({ added, removed, changed })

    return { added, removed, changed, warnings, totalVariation }
  })
}

export async function submitBoq(ctx: { orgId: string }, boqId: string) {
  const row = await withTenantContext({ orgId: ctx.orgId }, async (db) => {
    const boq = await db.query.constructionBoqs.findFirst({ where: and(eq(constructionBoqs.id, boqId), eq(constructionBoqs.orgId, ctx.orgId)) })
    if (!boq) throw new ServiceError("BOQ not found", 404)
    if (boq.status !== "draft") throw new ServiceError("Only a draft BOQ can be submitted", 400)
    const [updated] = await db.update(constructionBoqs).set({ status: "submitted", updatedAt: new Date() }).where(eq(constructionBoqs.id, boqId)).returning()
    return updated
  })

  // Wave 126: fire-and-forget automation trigger -- a revision touching
  // already-executed scope should be discoverable by an automation rule,
  // not just the soft warning compareBoq() already returns in its response.
  if (row.parentBoqId) {
    void compareBoq({ orgId: ctx.orgId }, row.id).then((comparison) => {
      if (comparison.warnings.length > 0) {
        void import("./automation-rule-service").then(({ evaluateAndRunRules }) =>
          evaluateAndRunRules({ orgId: ctx.orgId }, "construction_boq.variation_on_completed_scope", {
            boqId: row.id, projectId: row.projectId, warningCount: comparison.warnings.length,
          })
        )
      }
    })
  }
  return row
}

// R46/E-126b: no DELETE existed for a BOQ at all -- the demo-gate smoke
// suite (e2e/demo-gate-smoke.spec.ts) creates real, timestamped BOQs on
// every CI run with nowhere to clean them up, so the count of ""R-B1
// smoke ..."" rows on the shared demo project grew unbounded (165 -> 170 ->
// 204 over three sessions) until an afterEach in that spec could call a
// real endpoint. Scoped the same way every other mutator in this file is
// (ctx.orgId via withTenantContext -- a caller can only ever delete a BOQ
// inside their OWN org, so this is not demo/test-specific, just a normal
// missing CRUD operation). Restricted to status "draft" only: once a BOQ
// has been submitted/approved it represents real, potentially executed
// scope and must go through submitBoq/approveBoq's own state machine (a
// revision or explicit descope), never a silent delete -- this also means
// the smoke suite's own BOQs (always left in "draft", never submitted)
// are always eligible for its own afterEach to remove.
export async function deleteBoq(ctx: { orgId: string }, boqId: string) {
  return withTenantContext({ orgId: ctx.orgId }, async (db) => {
    const boq = await db.query.constructionBoqs.findFirst({ where: and(eq(constructionBoqs.id, boqId), eq(constructionBoqs.orgId, ctx.orgId)) })
    if (!boq) throw new ServiceError("BOQ not found", 404)
    if (boq.status !== "draft") throw new ServiceError("Only a draft BOQ can be deleted -- submit/approve implies real scope that must be revised, not silently removed", 400)

    const lineItemRows = await db.query.constructionBoqLineItems.findMany({ where: eq(constructionBoqLineItems.boqId, boqId) })
    const lineItemIds = lineItemRows.map((li) => li.id)
    if (lineItemIds.length > 0) {
      await db.delete(constructionWorkProgressEntries).where(inArray(constructionWorkProgressEntries.boqLineItemId, lineItemIds))
      await db.delete(constructionBoqLineItems).where(eq(constructionBoqLineItems.boqId, boqId))
    }
    await db.delete(constructionBoqs).where(eq(constructionBoqs.id, boqId))
    return { deleted: true, id: boqId, projectId: boq.projectId, lineItemsDeleted: lineItemIds.length }
  }).then((result) => {
    bustProjectDashboardCache(ctx.orgId, result.projectId)
    return result
  })
}

export async function approveBoq(ctx: { orgId: string; userId: string }, boqId: string) {
  return withTenantContext({ orgId: ctx.orgId, userId: ctx.userId }, async (db) => {
    const boq = await db.query.constructionBoqs.findFirst({ where: and(eq(constructionBoqs.id, boqId), eq(constructionBoqs.orgId, ctx.orgId)) })
    if (!boq) throw new ServiceError("BOQ not found", 404)
    if (boq.status !== "submitted") throw new ServiceError("Only a submitted BOQ can be approved", 400)
    if (isSelfApproval(boq.createdById, ctx.userId)) {
      throw new ServiceError("You cannot approve a BOQ you created yourself -- an independent approver is required", 403)
    }
    const [row] = await db.update(constructionBoqs)
      .set({ status: "approved", approvedById: ctx.userId, approvedAt: new Date(), updatedAt: new Date() })
      .where(eq(constructionBoqs.id, boqId)).returning()
    return row
  })
}
