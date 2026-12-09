// Sumeet requirement (new, 2026-09-18): "PROJEXA-AI.COM SHOULD BE ABLE TO
// CAPTURE, ANALYZE, FIX, ALL OF THESE AS A SOFTWARE FOR EVERY PROJECT" -- 28
// individually-investigable failure modes (of the 31 given; items 29-31 are
// meta-statements about the system as a whole, not individually testable).
//
// ★ EVERY CHECK BELOW IS DETERMINISTIC AND BOOLEAN, PER RECORD ★. None of
// these are AI judgment calls, heuristics with a confidence score, or fuzzy
// matches -- each is a plain SQL-expressible predicate over already-real
// columns (some added by this same change, see schema.ts's own comments on
// each new column for why). A record either satisfies the predicate or it
// doesn't; there is no "maybe".
//
// ★ SEVERAL ITEMS SHARE ONE REAL DETECTOR, ON PURPOSE (X-27 "single
// producer" discipline, same rule boq-analysis-service.ts's own header
// states) ★. The Owner's 31 items are not 31 independent facts -- several
// name the same underlying gap from a different angle:
//   - #1 ("extra work done, never captured") and #8 ("work happened not
//     captured") are the SAME signal (siteDiaryWithoutProgressEntry) --
//     "extra" work is still "work", and this codebase has exactly one way
//     to notice work happened with nothing capturing it: a diary entry with
//     no matching progress entry that day.
//   - #13 ("new scope of work decided") and #14 ("new BOQ decided") are the
//     same signal (newBoqRevisions) because this product's own design
//     already makes BOQ the record of scope (R-96's own recorded caveat).
//   - #15 ("customer approval on new scope") and #16 ("... on new BOQ") are
//     the same signal (boqCustomerApproval) for the identical reason.
//   - #26 ("user forgets") reuses #20's detector (a missed daily report IS
//     the forgetting); #27 ("user doesn't remember") reuses #18's detector
//     (material issued with no BOQ line recorded IS not remembering which
//     line it was for).
// Each is still exposed under its own Owner-facing key below, so nothing is
// silently hidden -- but the CODE computing it is written once.
//
// ★ WHAT NEEDED NEW SCHEMA, AND WHAT DIDN'T ★ -- see schema.ts's own
// comments on each new column/table added alongside this file
// (construction_work_progress_entries.drawing_document_id/*, construction_
// change_orders.boq_revision_id, construction_boqs.customer_approved_*,
// construction_interim_bills.retention_released_*, construction_labour_
// roster.employee_id, erp_purchase_order_items/erp_purchase_invoice_items.
// boq_line_item_id, and the two new tables construction_vendor_disputes/
// construction_customer_complaints) -- roughly half the 28 items needed a
// real new fact recorded somewhere; the rest were already fully answerable
// from existing tables and simply had never been joined this way before.
import { and, asc, eq, gte, inArray, isNull, isNotNull, ne, lt, sql } from "drizzle-orm"
import { withTenantContext, type TenantDb } from "@/lib/db/tenant-scoped"
import {
  constructionSiteDiaries, constructionWorkProgressEntries,
  constructionChangeOrders, constructionBoqs, constructionBoqLineItems,
  constructionMaterialIssues, constructionLabourRoster, constructionPunchListItems,
  constructionInterimBills, constructionInterimBillLineItems,
  constructionVendorDisputes, constructionCustomerComplaints,
  erpPurchaseInvoices, erpPurchaseInvoiceItems,
  documents, projects, esignatureSigners,
} from "@/lib/db"
import { ServiceError } from "./compliance-service"
import { changeOrderTransitionAfter } from "./esignature-service"
export { ServiceError }

export type ExceptionsContext = { orgId: string }

/**
 * What real table `id` (or `linkId`, when present) refers to -- lets a UI
 * build a real drill-down link to the record's own screen instead of just
 * displaying a bare id. "date" means `id` is a calendar date, not a record
 * (nothing to link to). A type with no real per-record screen in PROJEXA
 * today (vendor_dispute, customer_complaint, invoice_item) is still tagged
 * honestly rather than omitted, so a UI can show "no drill-down yet" instead
 * of silently rendering a dead link.
 */
export type ExceptionRecordType =
  | "change_order" | "boq" | "boq_line_item" | "work_progress_entry" | "site_diary"
  | "material_issue" | "labour_roster" | "punch_list_item" | "interim_bill"
  | "vendor_dispute" | "customer_complaint" | "invoice_item" | "date"

/** One flagged record, always citing exactly which row and why -- never a bare count with no way to look at the evidence. */
export type ExceptionRecord = {
  id: string
  detail: string
  recordType?: ExceptionRecordType
  /** The id to actually navigate to, when it differs from `id` (e.g. a material ISSUE's own id vs. the MATERIAL its object screen is keyed by). Falls back to `id` when absent. */
  linkId?: string
}

/** Sumeet's own item number/title, the deterministic boolean verdict, and the flagged rows (empty array = verdict false for every record checked). */
export type ExceptionCheck = {
  item: number
  title: string
  /** True if ANY record was flagged -- "this project currently has this problem". */
  flagged: boolean
  count: number
  records: ExceptionRecord[]
  /** The exact predicate, in words, so a reader can verify the boolean without reading the code. */
  formula: string
}

const TODAY = () => new Date().toISOString().slice(0, 10)

// ─────────────────────────────────────────────────────────────────────────
// #1 / #8 -- SHARED DETECTOR: a site diary was filed for a date, but no
// work-progress entry exists for the same project+date. A diary with real
// text in workDone but zero progress entries is exactly "work happened
// (someone wrote it down in the diary) but nothing captured it as
// measurable progress" -- deterministic set difference, not a heuristic.
// ─────────────────────────────────────────────────────────────────────────
export async function findDiaryWithoutProgressEntry(db: TenantDb, orgId: string, projectId: string): Promise<ExceptionRecord[]> {
  const diaries = await db.query.constructionSiteDiaries.findMany({
    where: and(eq(constructionSiteDiaries.orgId, orgId), eq(constructionSiteDiaries.projectId, projectId), isNotNull(constructionSiteDiaries.workDone)),
    columns: { id: true, diaryDate: true, workDone: true },
  })
  const progressDates = new Set(
    (await db.query.constructionWorkProgressEntries.findMany({
      where: and(eq(constructionWorkProgressEntries.orgId, orgId), eq(constructionWorkProgressEntries.projectId, projectId)),
      columns: { entryDate: true },
    })).map((p) => p.entryDate)
  )
  return diaries
    .filter((d) => d.workDone && d.workDone.trim().length > 0 && !progressDates.has(d.diaryDate))
    .map((d) => ({ id: d.id, detail: `Diary ${d.diaryDate} records work done but no progress entry exists for that date`, recordType: "site_diary" as const }))
}

// ─────────────────────────────────────────────────────────────────────────
// #2 -- an APPROVED change order (real extra scope, cost impact != 0) whose
// linked BOQ revision (boqRevisionId) has never had a single interim bill
// raised against ANY of its line items. "Approved and priced into the BOQ,
// never billed."
// ─────────────────────────────────────────────────────────────────────────
export async function findApprovedChangeOrdersNeverBilled(db: TenantDb, orgId: string, projectId: string): Promise<ExceptionRecord[]> {
  const orders = await db.query.constructionChangeOrders.findMany({
    where: and(
      eq(constructionChangeOrders.orgId, orgId), eq(constructionChangeOrders.projectId, projectId),
      eq(constructionChangeOrders.status, "approved"), ne(constructionChangeOrders.costImpact, "0"),
      isNotNull(constructionChangeOrders.boqRevisionId)
    ),
    columns: { id: true, number: true, boqRevisionId: true, costImpact: true },
  })
  if (orders.length === 0) return []
  // Batched, not per-CO (fixed 2026-09-21 -- this used to run 2 extra
  // queries PER change order, a real N+1 that was a direct contributor to
  // getProjectExceptions() timing out at 60s on the real demo project, see
  // ai-os/boss/ACTIVE-CLAIMS.yaml). One IN-lookup for every revision's line
  // items, one more for which of those line items has ever been billed,
  // then cross-referenced in memory.
  const revisionIds = [...new Set(orders.map((o) => o.boqRevisionId!))]
  const lineItems = await db.query.constructionBoqLineItems.findMany({
    where: sql`${constructionBoqLineItems.boqId} IN (${sql.join(revisionIds.map((id) => sql`${id}`), sql`, `)})`,
    columns: { id: true, boqId: true },
  })
  const lineItemIdsByBoq = new Map<string, string[]>()
  for (const li of lineItems) lineItemIdsByBoq.set(li.boqId, [...(lineItemIdsByBoq.get(li.boqId) ?? []), li.id])
  const allLineItemIds = lineItems.map((l) => l.id)
  const billedLineItemIds = allLineItemIds.length === 0 ? new Set<string>() : new Set(
    (await db.query.constructionInterimBillLineItems.findMany({
      where: sql`${constructionInterimBillLineItems.boqLineItemId} IN (${sql.join(allLineItemIds.map((id) => sql`${id}`), sql`, `)})`,
      columns: { boqLineItemId: true },
    })).map((b) => b.boqLineItemId)
  )
  const out: ExceptionRecord[] = []
  for (const co of orders) {
    const ids = lineItemIdsByBoq.get(co.boqRevisionId!) ?? []
    if (ids.length === 0) continue
    const billed = ids.some((id) => billedLineItemIds.has(id))
    if (!billed) out.push({ id: co.id, detail: `CO-${co.number} approved (cost impact ${co.costImpact}) and linked to a BOQ revision, but no interim bill has ever been raised against it`, recordType: "change_order" })
  }
  return out
}

// ─────────────────────────────────────────────────────────────────────────
// #3 / #4 -- a work-progress entry names a drawing (drawingDocumentId) that
// is either not yet confirmed (#3) or superseded (#4, isLatestVersion=false).
// ─────────────────────────────────────────────────────────────────────────
export async function findUnconfirmedDrawingProgress(db: TenantDb, orgId: string, projectId: string): Promise<ExceptionRecord[]> {
  const rows = await db.query.constructionWorkProgressEntries.findMany({
    where: and(
      eq(constructionWorkProgressEntries.orgId, orgId), eq(constructionWorkProgressEntries.projectId, projectId),
      isNotNull(constructionWorkProgressEntries.drawingDocumentId), isNull(constructionWorkProgressEntries.drawingConfirmedAt)
    ),
    columns: { id: true, entryDate: true, drawingDocumentId: true },
  })
  return rows.map((r) => ({ id: r.id, detail: `Progress entry ${r.entryDate} built from drawing ${r.drawingDocumentId} with no confirmation on record`, recordType: "work_progress_entry" as const }))
}

export async function findOldDrawingProgress(db: TenantDb, orgId: string, projectId: string): Promise<ExceptionRecord[]> {
  const rows = await db.query.constructionWorkProgressEntries.findMany({
    where: and(eq(constructionWorkProgressEntries.orgId, orgId), eq(constructionWorkProgressEntries.projectId, projectId), isNotNull(constructionWorkProgressEntries.drawingDocumentId)),
    columns: { id: true, entryDate: true, drawingDocumentId: true },
  })
  if (rows.length === 0) return []
  // Batched, not per-row (fixed 2026-09-21, same N+1 class as the other
  // detectors flagged in ai-os/boss/ACTIVE-CLAIMS.yaml's 2026-09-21 entry).
  const docIds = [...new Set(rows.map((r) => r.drawingDocumentId!))]
  const docs = await db.query.documents.findMany({
    where: sql`${documents.id} IN (${sql.join(docIds.map((id) => sql`${id}`), sql`, `)})`,
    columns: { id: true, isLatestVersion: true, name: true },
  })
  const docById = new Map(docs.map((d) => [d.id, d]))
  const out: ExceptionRecord[] = []
  for (const r of rows) {
    const doc = docById.get(r.drawingDocumentId!)
    if (doc && !doc.isLatestVersion) out.push({ id: r.id, detail: `Progress entry ${r.entryDate} built from a superseded drawing (${doc.name})`, recordType: "work_progress_entry" })
  }
  return out
}

// ─────────────────────────────────────────────────────────────────────────
// #5 -- a change order still 'pending_approval' more than STUCK_APPROVAL_DAYS
// after it was created (createdAt), with no approvedAt/rejectedAt recorded.
// ─────────────────────────────────────────────────────────────────────────
export const STUCK_APPROVAL_DAYS = 7

/**
 * EXC-ITEM-05 (Phase 2): the alert hook. Called with the stuck records and their scope when, and only when, some exist, so the
 * caller can raise a notification. A hook that throws never loses the records or breaks the report.
 */
export type StuckApprovalsAlert = (records: ExceptionRecord[], scope: { orgId: string; projectId: string }) => void | Promise<void>

export async function findStuckApprovals(db: TenantDb, orgId: string, projectId: string, onStuck?: StuckApprovalsAlert): Promise<ExceptionRecord[]> {
  const cutoff = new Date(Date.now() - STUCK_APPROVAL_DAYS * 24 * 60 * 60 * 1000)
  const rows = await db.query.constructionChangeOrders.findMany({
    where: and(
      eq(constructionChangeOrders.orgId, orgId), eq(constructionChangeOrders.projectId, projectId),
      eq(constructionChangeOrders.status, "pending_approval"), lt(constructionChangeOrders.createdAt, cutoff)
    ),
    columns: { id: true, number: true, createdAt: true },
  })
  const records = rows.map((r) => ({ id: r.id, detail: `CO-${r.number} has been pending_approval since ${r.createdAt.toISOString().slice(0, 10)}, over ${STUCK_APPROVAL_DAYS} days with no decision`, recordType: "change_order" as const }))
  if (onStuck && records.length > 0) {
    try {
      await onStuck(records, { orgId, projectId })
    } catch (error) {
      console.error("stuck-approvals alert hook failed:", error)
    }
  }
  return records
}

// ─────────────────────────────────────────────────────────────────────────
// #6 -- an approved change order self-approved by its own requester
// (approvedById === requestedById) -- no independent check on the decision.
// ─────────────────────────────────────────────────────────────────────────
export async function findSelfApprovedChangeOrders(db: TenantDb, orgId: string, projectId: string): Promise<ExceptionRecord[]> {
  const rows = await db.query.constructionChangeOrders.findMany({
    where: and(eq(constructionChangeOrders.orgId, orgId), eq(constructionChangeOrders.projectId, projectId), eq(constructionChangeOrders.status, "approved")),
    columns: { id: true, number: true, requestedById: true, approvedById: true },
  })
  return rows.filter((r) => r.approvedById && r.approvedById === r.requestedById)
    .map((r) => ({ id: r.id, detail: `CO-${r.number} was approved by the same person who requested it -- no independent approval`, recordType: "change_order" as const }))
}

// ─────────────────────────────────────────────────────────────────────────
// #7 -- "work without approval happened": a work-progress entry recorded
// against a BOQ line whose BOQ had no approval covering that work. Two
// deterministic halves (fixed 2026-09-30, EXC-ITEM-07 live verification):
//   (a) the BOQ was NEVER approved -- status draft/submitted, or superseded
//       with approvedAt NULL. createBoqRevision() supersedes ANY parent,
//       draft included (no status guard), so status='superseded' alone does
//       not mean "was approved" -- live data on 2026-09-30 had 1431
//       superseded BOQs with approvedAt NULL and exactly 1 with it set.
//   (b) the BOQ WAS approved (status approved, or superseded with approvedAt
//       set -- approveBoq() always stamps approvedAt) but the entry is dated
//       BEFORE the approval date: the work happened before approval existed.
//       Compared as calendar dates, entry_date < approvedAt's UTC date, so a
//       same-day entry is given the benefit of the doubt.
// The previous version flagged every non-'approved' status, which (i) wrongly
// flagged work done under a BOQ that WAS approved at the time and was later
// superseded by a revision, and (ii) never flagged work logged before an
// approved BOQ's approval date -- the literal reading of Sumeet's item #7.
// An approved BOQ with approvedAt NULL (7 seed rows live, never produced by
// the real approve path) cannot be timed, so it is treated as approved.
// ─────────────────────────────────────────────────────────────────────────
export async function findWorkWithoutApprovedBoq(db: TenantDb, orgId: string, projectId: string): Promise<ExceptionRecord[]> {
  const entries = await db.query.constructionWorkProgressEntries.findMany({
    where: and(eq(constructionWorkProgressEntries.orgId, orgId), eq(constructionWorkProgressEntries.projectId, projectId), isNotNull(constructionWorkProgressEntries.boqLineItemId)),
    columns: { id: true, entryDate: true, boqLineItemId: true },
  })
  if (entries.length === 0) return []
  // Batched, not per-entry (fixed 2026-09-21). The old boqStatusCache only
  // deduped the SECOND query (boq status by boqId) -- the FIRST query (BOQ
  // line by boqLineItemId) still ran once per entry, a real N+1.
  const lineIds = [...new Set(entries.map((e) => e.boqLineItemId!))]
  const lines = await db.query.constructionBoqLineItems.findMany({
    where: sql`${constructionBoqLineItems.id} IN (${sql.join(lineIds.map((id) => sql`${id}`), sql`, `)})`,
    columns: { id: true, boqId: true },
  })
  const boqIdByLineId = new Map(lines.map((l) => [l.id, l.boqId]))
  const boqIds = [...new Set(lines.map((l) => l.boqId))]
  const boqs = boqIds.length === 0 ? [] : await db.query.constructionBoqs.findMany({
    where: sql`${constructionBoqs.id} IN (${sql.join(boqIds.map((id) => sql`${id}`), sql`, `)})`,
    columns: { id: true, status: true, approvedAt: true },
  })
  const boqById = new Map(boqs.map((b) => [b.id, b]))
  const out: ExceptionRecord[] = []
  for (const e of entries) {
    const boqId = boqIdByLineId.get(e.boqLineItemId!)
    if (!boqId) continue
    const boq = boqById.get(boqId)
    const status = boq?.status ?? "unknown"
    const approvedAt = boq?.approvedAt ?? null
    const everApproved = status === "approved" || (status === "superseded" && approvedAt !== null)
    if (!everApproved) {
      out.push({ id: e.id, detail: `Progress entry ${e.entryDate} recorded against a BOQ line whose BOQ status is '${status}' and was never approved`, recordType: "work_progress_entry" })
      continue
    }
    const approvedOn = approvedAt ? approvedAt.toISOString().slice(0, 10) : null
    if (approvedOn && e.entryDate < approvedOn) {
      out.push({ id: e.id, detail: `Progress entry ${e.entryDate} recorded before its BOQ was approved on ${approvedOn}`, recordType: "work_progress_entry" })
    }
  }
  return out
}

// ─────────────────────────────────────────────────────────────────────────
// #9 -- a BOQ line with real logged progress (percentComplete > 0) that has
// never had a single interim-bill line item raised against it.
// ─────────────────────────────────────────────────────────────────────────
export async function findProgressNeverBilled(db: TenantDb, orgId: string, projectId: string): Promise<ExceptionRecord[]> {
  const entries = await db.query.constructionWorkProgressEntries.findMany({
    where: and(eq(constructionWorkProgressEntries.orgId, orgId), eq(constructionWorkProgressEntries.projectId, projectId), isNotNull(constructionWorkProgressEntries.boqLineItemId), sql`${constructionWorkProgressEntries.percentComplete}::numeric > 0`),
    columns: { boqLineItemId: true },
  })
  const lineIds = [...new Set(entries.map((e) => e.boqLineItemId!))]
  if (lineIds.length === 0) return []
  // Batched, not per-lineId (fixed 2026-09-21) -- this used to run up to 2
  // extra queries per distinct BOQ line, a real N+1.
  const billedLineItemIds = new Set(
    (await db.query.constructionInterimBillLineItems.findMany({
      where: sql`${constructionInterimBillLineItems.boqLineItemId} IN (${sql.join(lineIds.map((id) => sql`${id}`), sql`, `)})`,
      columns: { boqLineItemId: true },
    })).map((b) => b.boqLineItemId)
  )
  const unbilledLineIds = lineIds.filter((id) => !billedLineItemIds.has(id))
  const out: ExceptionRecord[] = []
  if (unbilledLineIds.length > 0) {
    // A BOQ line item has no object screen of its own -- link to its
    // parent BOQ (the real, addressable "scope" screen) instead.
    const lines = await db.query.constructionBoqLineItems.findMany({
      where: sql`${constructionBoqLineItems.id} IN (${sql.join(unbilledLineIds.map((id) => sql`${id}`), sql`, `)})`,
      columns: { id: true, boqId: true },
    })
    const boqIdByLineId = new Map(lines.map((l) => [l.id, l.boqId]))
    for (const lineId of unbilledLineIds) {
      out.push({ id: lineId, detail: `BOQ line ${lineId} has logged progress but no interim bill has ever been raised against it`, recordType: "boq_line_item", linkId: boqIdByLineId.get(lineId) })
    }
  }
  return out
}

// ─────────────────────────────────────────────────────────────────────────
// #10 -- any open vendor dispute.
// ─────────────────────────────────────────────────────────────────────────
export async function findOpenVendorDisputes(db: TenantDb, orgId: string, projectId: string): Promise<ExceptionRecord[]> {
  const rows = await db.query.constructionVendorDisputes.findMany({
    where: and(eq(constructionVendorDisputes.orgId, orgId), eq(constructionVendorDisputes.projectId, projectId), eq(constructionVendorDisputes.status, "open")),
    columns: { id: true, description: true, amountDisputed: true },
  })
  // No vendor-dispute object screen exists in PROJEXA today -- tagged
  // "vendor_dispute" so a UI can honestly show "no drill-down yet" rather
  // than render a link to a page that doesn't exist.
  return rows.map((r) => ({ id: r.id, detail: `Open vendor dispute: ${r.description}${r.amountDisputed ? ` (${r.amountDisputed} disputed)` : ""}`, recordType: "vendor_dispute" as const }))
}

// ─────────────────────────────────────────────────────────────────────────
// #11 / #12 -- customer complaints. #12 is any open complaint; #11 is the
// subset specifically categorised 'work_dispute'.
// ─────────────────────────────────────────────────────────────────────────
export async function findOpenCustomerComplaints(db: TenantDb, orgId: string, projectId: string, category?: string): Promise<ExceptionRecord[]> {
  const rows = await db.query.constructionCustomerComplaints.findMany({
    where: and(
      eq(constructionCustomerComplaints.orgId, orgId), eq(constructionCustomerComplaints.projectId, projectId),
      eq(constructionCustomerComplaints.status, "open"),
      category ? eq(constructionCustomerComplaints.category, category) : undefined
    ),
    columns: { id: true, description: true, severity: true, category: true },
  })
  // No customer-complaint object screen exists in PROJEXA today -- same
  // honest-tagging reasoning as findOpenVendorDisputes above.
  return rows.map((r) => ({ id: r.id, detail: `Open complaint (${r.severity}, ${r.category}): ${r.description}`, recordType: "customer_complaint" as const }))
}

// ─────────────────────────────────────────────────────────────────────────
// #13 / #14 -- a BOQ revision exists (parentBoqId set, i.e. this is not the
// original version) -- the record of "new scope"/"new BOQ" being decided.
// ─────────────────────────────────────────────────────────────────────────
export async function findNewBoqRevisions(db: TenantDb, orgId: string, projectId: string): Promise<ExceptionRecord[]> {
  const rows = await db.query.constructionBoqs.findMany({
    where: and(eq(constructionBoqs.orgId, orgId), eq(constructionBoqs.projectId, projectId), isNotNull(constructionBoqs.parentBoqId)),
    columns: { id: true, version: true, title: true, createdAt: true },
  })
  return rows.map((r) => ({ id: r.id, detail: `BOQ revision v${r.version} ("${r.title}") created ${r.createdAt.toISOString().slice(0, 10)}`, recordType: "boq" as const }))
}

// ─────────────────────────────────────────────────────────────────────────
// #15 / #16 -- a BOQ revision with no customer approval on record
// (customerApprovedAt IS NULL) despite being internally approved.
// ─────────────────────────────────────────────────────────────────────────
export async function findBoqWithoutCustomerApproval(db: TenantDb, orgId: string, projectId: string): Promise<ExceptionRecord[]> {
  const rows = await db.query.constructionBoqs.findMany({
    where: and(eq(constructionBoqs.orgId, orgId), eq(constructionBoqs.projectId, projectId), eq(constructionBoqs.status, "approved"), isNull(constructionBoqs.customerApprovedAt)),
    columns: { id: true, version: true, title: true },
  })
  if (rows.length === 0) return []

  // EXC-ITEM-15/16 (Phase 2): the customer's approval is also on record when a change order priced into this BOQ revision was
  // e-signed by every signer. "Signed" is esignature-service.ts's own change-order definition (changeOrderTransitionAfter: at
  // least one signer, all signed), reused rather than re-derived, so the two can never disagree about what "signed" means.
  const boqIds = new Set(rows.map((r) => r.id))
  const changeOrders = await db.query.constructionChangeOrders.findMany({
    where: and(eq(constructionChangeOrders.orgId, orgId), eq(constructionChangeOrders.projectId, projectId), isNotNull(constructionChangeOrders.boqRevisionId), isNotNull(constructionChangeOrders.esignatureRequestId)),
    columns: { boqRevisionId: true, esignatureRequestId: true },
  })
  const linked = changeOrders.filter((c) => c.boqRevisionId && c.esignatureRequestId && boqIds.has(c.boqRevisionId))
  const signedBoqIds = new Set<string>()
  if (linked.length > 0) {
    const requestIds = [...new Set(linked.map((c) => c.esignatureRequestId!))]
    const signers = await db.query.esignatureSigners.findMany({
      where: and(eq(esignatureSigners.orgId, orgId), inArray(esignatureSigners.requestId, requestIds)),
      columns: { requestId: true, status: true },
    })
    const now = new Date()
    for (const c of linked) {
      const mine = signers.filter((s) => s.requestId === c.esignatureRequestId)
      if (changeOrderTransitionAfter("sign", "change_order", mine, now)?.status === "approved") signedBoqIds.add(c.boqRevisionId!)
    }
  }
  return rows.filter((r) => !signedBoqIds.has(r.id)).map((r) => ({ id: r.id, detail: `BOQ v${r.version} ("${r.title}") is internally approved with no customer approval on record`, recordType: "boq" as const }))
}

// ─────────────────────────────────────────────────────────────────────────
// #17 -- an approved change order with no BOQ revision linked at all
// (approved without ever being compared against/priced into the BOQ).
// ─────────────────────────────────────────────────────────────────────────
export async function findApprovalsWithoutBoqComparison(db: TenantDb, orgId: string, projectId: string): Promise<ExceptionRecord[]> {
  const rows = await db.query.constructionChangeOrders.findMany({
    where: and(eq(constructionChangeOrders.orgId, orgId), eq(constructionChangeOrders.projectId, projectId), eq(constructionChangeOrders.status, "approved"), isNull(constructionChangeOrders.boqRevisionId)),
    columns: { id: true, number: true },
  })
  return rows.map((r) => ({ id: r.id, detail: `CO-${r.number} was approved with no BOQ revision ever linked to it`, recordType: "change_order" as const }))
}

// ─────────────────────────────────────────────────────────────────────────
// #18 / #27 -- material issued with no BOQ line item recorded.
//
// erp_purchase_order_items also gained a boq_line_item_id column alongside
// this change (schema.ts's own comment on it), for the SAME class of check
// at the purchase-order stage -- but erp_purchase_orders itself has no
// project_id at all (it is org-wide/company-scoped only, unlike
// construction_material_issues), so a per-PROJECT version of that check
// cannot be built without either fabricating a project link this table
// does not have, or widening this to an org-wide procurement-governance
// report instead of a per-project one. Left as a real, available column
// for that future, differently-scoped report rather than forcing an
// unreliable project filter onto a table that was never project-scoped.
// ─────────────────────────────────────────────────────────────────────────
export async function findMaterialWithoutBoqLine(db: TenantDb, orgId: string, projectId: string): Promise<ExceptionRecord[]> {
  const issues = await db.query.constructionMaterialIssues.findMany({
    where: and(eq(constructionMaterialIssues.orgId, orgId), eq(constructionMaterialIssues.projectId, projectId), isNull(constructionMaterialIssues.boqLineItemId)),
    columns: { id: true, issuedDate: true, quantity: true, materialId: true },
  })
  // A material ISSUE has no object screen of its own -- link to the
  // MATERIAL it issued (the real, addressable /materials/[id] screen).
  return issues.map((r) => ({ id: r.id, detail: `Material issued ${r.issuedDate} (qty ${r.quantity}) with no BOQ line recorded`, recordType: "material_issue" as const, linkId: r.materialId }))
}

// ─────────────────────────────────────────────────────────────────────────
// #19 -- material issued for a BOQ line's activity AFTER work-progress
// entries already exist for that activity dated before the material
// arrived ("late"), or the same material issued twice for the same project
// within DUPLICATE_WINDOW_DAYS ("twice").
// ─────────────────────────────────────────────────────────────────────────
export const DUPLICATE_MATERIAL_WINDOW_DAYS = 3

export async function findLateOrDuplicateMaterial(db: TenantDb, orgId: string, projectId: string): Promise<ExceptionRecord[]> {
  const issues = await db.query.constructionMaterialIssues.findMany({
    where: and(eq(constructionMaterialIssues.orgId, orgId), eq(constructionMaterialIssues.projectId, projectId)),
    columns: { id: true, materialId: true, issuedDate: true, boqLineItemId: true },
  })
  const out: ExceptionRecord[] = []
  // One record per issue (fixed 2026-09-30): an issue that is BOTH a
  // re-issue inside the window AND late used to be pushed twice under the
  // same id -- two rows with the same React key on the exceptions screen.
  // The second reason is now appended to the first record's detail.
  const flaggedById = new Map<string, ExceptionRecord>()
  const flag = (rec: ExceptionRecord) => {
    const existing = flaggedById.get(rec.id)
    if (existing) { existing.detail = `${existing.detail}; also: ${rec.detail}`; return }
    flaggedById.set(rec.id, rec)
    out.push(rec)
  }

  // Duplicate: same material issued twice within the window. Same-day ties
  // are ordered by id (fixed 2026-09-30) -- the old comparator never
  // returned 0, so WHICH of two same-day issues got flagged depended on the
  // sort algorithm, not on the data.
  const byMaterial = new Map<string, typeof issues>()
  for (const i of issues) byMaterial.set(i.materialId, [...(byMaterial.get(i.materialId) ?? []), i])
  for (const [materialId, rows] of byMaterial) {
    const sorted = [...rows].sort((a, b) => (a.issuedDate === b.issuedDate ? (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) : a.issuedDate < b.issuedDate ? -1 : 1))
    for (let i = 1; i < sorted.length; i++) {
      const days = (new Date(sorted[i].issuedDate).getTime() - new Date(sorted[i - 1].issuedDate).getTime()) / 86_400_000
      if (days <= DUPLICATE_MATERIAL_WINDOW_DAYS) {
        flag({ id: sorted[i].id, detail: `Material ${materialId} issued again ${sorted[i].issuedDate}, only ${days}d after the previous issue -- possible duplicate order`, recordType: "material_issue", linkId: materialId })
      }
    }
  }

  // Late: material issued after work-progress on its own linked activity had
  // already started. Batched, not per-issue (fixed 2026-09-21) -- this used
  // to run up to 2 extra queries per material issue with a boqLineItemId, a
  // real N+1.
  const issuesWithLine = issues.filter((r) => r.boqLineItemId)
  if (issuesWithLine.length > 0) {
    const lineIds = [...new Set(issuesWithLine.map((i) => i.boqLineItemId!))]
    const lines = await db.query.constructionBoqLineItems.findMany({
      where: sql`${constructionBoqLineItems.id} IN (${sql.join(lineIds.map((id) => sql`${id}`), sql`, `)})`,
      columns: { id: true, activityId: true },
    })
    const activityIdByLineId = new Map(lines.map((l) => [l.id, l.activityId]))
    const activityIds = [...new Set(lines.map((l) => l.activityId).filter((a): a is string => !!a))]
    const earliestByActivity = new Map<string, string>()
    if (activityIds.length > 0) {
      const progressRows = await db.query.constructionWorkProgressEntries.findMany({
        where: and(
          sql`${constructionWorkProgressEntries.activityId} IN (${sql.join(activityIds.map((id) => sql`${id}`), sql`, `)})`,
          eq(constructionWorkProgressEntries.orgId, orgId)
        ),
        columns: { activityId: true, entryDate: true },
      })
      for (const p of progressRows) {
        const cur = earliestByActivity.get(p.activityId)
        if (cur === undefined || p.entryDate < cur) earliestByActivity.set(p.activityId, p.entryDate)
      }
    }
    for (const i of issuesWithLine) {
      const activityId = activityIdByLineId.get(i.boqLineItemId!)
      if (!activityId) continue
      const earliestDate = earliestByActivity.get(activityId)
      if (earliestDate && i.issuedDate > earliestDate) {
        flag({ id: i.id, detail: `Material issued ${i.issuedDate} for an activity that already had progress logged from ${earliestDate} -- arrived late`, recordType: "material_issue", linkId: i.materialId })
      }
    }
  }
  return out
}

// ─────────────────────────────────────────────────────────────────────────
// #20 / #26 -- SHARED DETECTOR: a calendar day within the project's own
// active date range (its earliest to latest work-progress entry) with no
// site diary at all. A genuine date-series anti-join, not a heuristic.
// ─────────────────────────────────────────────────────────────────────────
export async function findMissingDailyReports(db: TenantDb, orgId: string, projectId: string): Promise<ExceptionRecord[]> {
  const diaryDates = new Set(
    (await db.query.constructionSiteDiaries.findMany({ where: and(eq(constructionSiteDiaries.orgId, orgId), eq(constructionSiteDiaries.projectId, projectId)), columns: { diaryDate: true } })).map((d) => d.diaryDate)
  )
  const entryDates = (await db.query.constructionWorkProgressEntries.findMany({ where: and(eq(constructionWorkProgressEntries.orgId, orgId), eq(constructionWorkProgressEntries.projectId, projectId)), columns: { entryDate: true } })).map((e) => e.entryDate)
  if (entryDates.length === 0) return []
  const sorted = [...entryDates].sort()
  const start = new Date(sorted[0])
  const end = new Date(Math.min(new Date(sorted[sorted.length - 1]).getTime(), Date.now()))
  const out: ExceptionRecord[] = []
  // UTC day arithmetic (fixed 2026-09-30): `new Date("YYYY-MM-DD")` parses
  // as UTC midnight, but the old setDate()/getDate() stepped in the SERVER'S
  // LOCAL zone -- on any DST-observing host the 23h/25h transition days made
  // toISOString() repeat one calendar day and skip another (a missing diary
  // on the skipped day was silently never reported). Vercel runs in UTC so
  // production never hit it, but the detector must not depend on host TZ.
  for (let d = new Date(start); d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
    const iso = d.toISOString().slice(0, 10)
    if (!diaryDates.has(iso)) out.push({ id: iso, detail: `No site diary filed for ${iso}`, recordType: "date" })
  }
  return out
}

// ─────────────────────────────────────────────────────────────────────────
// #21 -- labour roster entries with no linked employee profile, so
// attendance/payroll can never be reconciled for them.
// ─────────────────────────────────────────────────────────────────────────
export async function findUnlinkedRoster(db: TenantDb, orgId: string, projectId: string): Promise<ExceptionRecord[]> {
  const rows = await db.query.constructionLabourRoster.findMany({
    where: and(eq(constructionLabourRoster.orgId, orgId), eq(constructionLabourRoster.projectId, projectId), eq(constructionLabourRoster.isActive, true), isNull(constructionLabourRoster.employeeId)),
    columns: { id: true, name: true },
  })
  return rows.map((r) => ({ id: r.id, detail: `Roster entry "${r.name}" has no linked employee profile -- cannot be reconciled against payroll`, recordType: "labour_roster" as const }))
}

// ─────────────────────────────────────────────────────────────────────────
// #22 -- ALREADY CLOSED, zero new work: resolveApprovedBoq() (boq-contract-
// value-service.ts) already deterministically answers "which BOQ revision
// is final" (highest version among status='approved' in the chain). This
// wrapper exists only so #22 has the same shape as every other item here.
// ─────────────────────────────────────────────────────────────────────────
export async function findAmbiguousBoqVersions(db: TenantDb, orgId: string, projectId: string): Promise<ExceptionRecord[]> {
  // A revision chain can only ever have ONE row with status='approved' at a
  // time by construction (createBoqRevision supersedes the parent when it
  // inserts the child -- see that function's own invariant). More than one
  // INDEPENDENT (non-chained) approved BOQ for the same project is
  // legitimate (E-116) and is not ambiguity -- so this only flags a true
  // chain violation: an approved row with an approved ANCESTOR anywhere up
  // its own parentBoqId chain.
  //
  // Fixed 2026-09-30 (EXC-ITEM-22 live verification): this used to compare
  // each approved row only with its DIRECT parent, so v1 approved -> v2
  // superseded -> v3 approved (two "final" versions in one chain, exactly
  // Sumeet's "which one is final") was never flagged. It now loads every
  // BOQ of the project (id/parent/status/version only -- the chain's
  // intermediate rows are not approved, so an approved-only read cannot see
  // through them) and walks each approved row's ancestors in memory.
  // parent_boq_id is UNIQUE, so a chain is linear; the `seen` set only
  // guards against a malformed cycle, never a legitimate branch.
  const boqs = await db.query.constructionBoqs.findMany({
    where: and(eq(constructionBoqs.orgId, orgId), eq(constructionBoqs.projectId, projectId)),
    columns: { id: true, parentBoqId: true, status: true, version: true },
  })
  const byId = new Map(boqs.map((b) => [b.id, b]))
  const out: ExceptionRecord[] = []
  for (const b of boqs) {
    if (b.status !== "approved") continue
    const seen = new Set([b.id])
    let ancestor = b.parentBoqId ? byId.get(b.parentBoqId) : undefined
    while (ancestor && !seen.has(ancestor.id)) {
      if (ancestor.status === "approved") {
        out.push({ id: b.id, detail: `BOQ v${b.version} and its earlier revision v${ancestor.version} in the same chain are BOTH status='approved' -- which one is final is ambiguous`, recordType: "boq" })
        break
      }
      seen.add(ancestor.id)
      ancestor = ancestor.parentBoqId ? byId.get(ancestor.parentBoqId) : undefined
    }
  }
  return out
}

// ─────────────────────────────────────────────────────────────────────────
// #23 -- the TOTAL amount subcontractors have invoiced against a BOQ line
// (summed over every non-cancelled purchase-invoice line linked to it)
// exceeds that line's cumulative billed-to-customer amount -- paying
// subcontractors more than has been certified to the customer for the same
// work. Every invoice line on an over-invoiced BOQ line is flagged, so each
// one can be opened and checked.
//
// Fixed 2026-09-30 (EXC-ITEM-23 live verification): this used to compare
// EACH invoice line on its own, so splitting one over-invoice across two
// lines/invoices (2 x 2000 against 3000 certified) was never flagged, and a
// CANCELLED purchase invoice still counted as money owed.
// ─────────────────────────────────────────────────────────────────────────
export async function findMismatchedSubcontractorInvoices(db: TenantDb, orgId: string, projectId: string): Promise<ExceptionRecord[]> {
  // Rebuilt 2026-09-21 (was the worst N+1 in this file: 3 extra queries PER
  // INVOICE LINE, and it started from EVERY org's invoice items with a
  // boqLineItemId set, not just this project's -- see
  // ai-os/boss/ACTIVE-CLAIMS.yaml's 2026-09-21 entry). Now starts from this
  // project's own BOQs (already org+project scoped) and works forward via
  // batched IN-lookups, so it never reads a row outside this project.
  const boqs = await db.query.constructionBoqs.findMany({
    where: and(eq(constructionBoqs.orgId, orgId), eq(constructionBoqs.projectId, projectId)),
    columns: { id: true },
  })
  if (boqs.length === 0) return []
  const boqIds = boqs.map((b) => b.id)
  const lines = await db.query.constructionBoqLineItems.findMany({
    where: sql`${constructionBoqLineItems.boqId} IN (${sql.join(boqIds.map((id) => sql`${id}`), sql`, `)})`,
    columns: { id: true },
  })
  if (lines.length === 0) return []
  const lineIds = lines.map((l) => l.id)
  const allInvoiceItems = await db.query.erpPurchaseInvoiceItems.findMany({
    where: sql`${erpPurchaseInvoiceItems.boqLineItemId} IN (${sql.join(lineIds.map((id) => sql`${id}`), sql`, `)})`,
    columns: { id: true, boqLineItemId: true, amount: true, invoiceId: true },
  })
  if (allInvoiceItems.length === 0) return []
  const invoiceIds = [...new Set(allInvoiceItems.map((i) => i.invoiceId))]
  const cancelledInvoiceIds = new Set(
    (await db.query.erpPurchaseInvoices.findMany({
      where: and(
        sql`${erpPurchaseInvoices.id} IN (${sql.join(invoiceIds.map((id) => sql`${id}`), sql`, `)})`,
        eq(erpPurchaseInvoices.status, "cancelled")
      ),
      columns: { id: true },
    })).map((i) => i.id)
  )
  const invoiceItems = allInvoiceItems.filter((i) => !cancelledInvoiceIds.has(i.invoiceId))
  if (invoiceItems.length === 0) return []
  const billedRows = await db.query.constructionInterimBillLineItems.findMany({
    where: sql`${constructionInterimBillLineItems.boqLineItemId} IN (${sql.join(lineIds.map((id) => sql`${id}`), sql`, `)})`,
    columns: { boqLineItemId: true, cumulativeAmount: true },
  })
  // The original per-item lookup ordered by cumulativeAmount desc and took
  // the first row -- i.e. the MAX cumulative amount ever billed for that
  // line. Reproduced here as an in-memory max reduction.
  const maxBilledByLine = new Map<string, number>()
  for (const b of billedRows) {
    const amt = Number(b.cumulativeAmount)
    const cur = maxBilledByLine.get(b.boqLineItemId)
    if (cur === undefined || amt > cur) maxBilledByLine.set(b.boqLineItemId, amt)
  }
  const invoicedByLine = new Map<string, number>()
  for (const item of invoiceItems) {
    invoicedByLine.set(item.boqLineItemId!, (invoicedByLine.get(item.boqLineItemId!) ?? 0) + Number(item.amount))
  }
  const out: ExceptionRecord[] = []
  for (const item of invoiceItems) {
    const billedAmount = maxBilledByLine.get(item.boqLineItemId!) ?? 0
    const invoicedTotal = invoicedByLine.get(item.boqLineItemId!) ?? 0
    if (invoicedTotal > billedAmount) {
      // No subcontractor-invoice object screen exists in PROJEXA today --
      // same honest-tagging reasoning as the vendor-dispute/customer-
      // complaint detectors above.
      out.push({ id: item.id, detail: `Subcontractor invoice line (${item.amount}) is part of ${invoicedTotal} invoiced against a BOQ line whose cumulative billed-to-customer amount is only ${billedAmount}`, recordType: "invoice_item" })
    }
  }
  return out
}

// ─────────────────────────────────────────────────────────────────────────
// #24 -- snags overdue and unresolved; retention still held despite every
// snag on the project being verified closed.
// ─────────────────────────────────────────────────────────────────────────
export async function findOverdueSnags(db: TenantDb, orgId: string, projectId: string): Promise<ExceptionRecord[]> {
  const today = TODAY()
  const rows = await db.query.constructionPunchListItems.findMany({
    where: and(eq(constructionPunchListItems.orgId, orgId), eq(constructionPunchListItems.projectId, projectId), ne(constructionPunchListItems.status, "verified_closed"), lt(constructionPunchListItems.dueDate, today)),
    columns: { id: true, number: true, description: true, dueDate: true },
  })
  return rows.map((r) => ({ id: r.id, detail: `Snag #${r.number} ("${r.description}") was due ${r.dueDate} and is still not verified closed`, recordType: "punch_list_item" as const }))
}

// Fixed 2026-09-30 (EXC-ITEM-24 live verification): "every snag verified
// closed" used to be checked only as "no snag is open", which is vacuously
// TRUE for a project with ZERO snags -- so every interim bill holding
// retention on a project whose snag list had not even started (i.e. most
// projects mid-construction) was flagged. It now requires at least one snag
// on record AND none of them open.
export async function findRetentionHeldDespiteSnagsClosed(db: TenantDb, orgId: string, projectId: string): Promise<ExceptionRecord[]> {
  const snags = await db.query.constructionPunchListItems.findMany({
    where: and(eq(constructionPunchListItems.orgId, orgId), eq(constructionPunchListItems.projectId, projectId)),
    columns: { status: true },
  })
  if (snags.length === 0) return [] // no snag list yet -- nothing has been closed out, so held retention is not a red flag
  if (snags.some((s) => s.status !== "verified_closed")) return [] // snags still open -- retention being held is not (yet) a red flag
  const bills = await db.query.constructionInterimBills.findMany({
    where: and(eq(constructionInterimBills.orgId, orgId), eq(constructionInterimBills.projectId, projectId), gte(constructionInterimBills.retentionAmount, "0.01")),
    columns: { id: true, billNumber: true, retentionAmount: true, retentionReleasedAmount: true, salesInvoiceId: true },
  })
  // linkId = the bill's own SALES INVOICE (2026-09-30): an interim bill has
  // no object screen of its own, but once invoiced its sales invoice does
  // (/invoices/[id] in PROJEXA and here). Left undefined when the bill has
  // not been invoiced yet -- the UI then opens Billing Milestones instead.
  return bills
    .filter((b) => Number(b.retentionReleasedAmount ?? 0) < Number(b.retentionAmount))
    .map((b) => ({ id: b.id, detail: `Interim bill #${b.billNumber} still holds ${Number(b.retentionAmount) - Number(b.retentionReleasedAmount ?? 0)} retention, despite every snag on this project being verified closed`, recordType: "interim_bill" as const, ...(b.salesInvoiceId ? { linkId: b.salesInvoiceId } : {}) }))
}

// ─────────────────────────────────────────────────────────────────────────
// #25 -- an approved change order with no attached evidence document at all
// (documents.linkedEntityType='construction_change_order') -- approved on
// someone's word, not on a recorded artefact.
// ─────────────────────────────────────────────────────────────────────────
export async function findApprovalsWithoutEvidence(db: TenantDb, orgId: string, projectId: string): Promise<ExceptionRecord[]> {
  const orders = await db.query.constructionChangeOrders.findMany({
    where: and(eq(constructionChangeOrders.orgId, orgId), eq(constructionChangeOrders.projectId, projectId), eq(constructionChangeOrders.status, "approved")),
    columns: { id: true, number: true },
  })
  if (orders.length === 0) return []
  // Batched, not per-CO (fixed 2026-09-21) -- this used to run one extra
  // query per approved change order, a real N+1.
  const orderIds = orders.map((o) => o.id)
  const evidenceDocs = await db.query.documents.findMany({
    where: and(
      eq(documents.orgId, orgId), eq(documents.linkedEntityType, "construction_change_order"),
      sql`${documents.linkedEntityId} IN (${sql.join(orderIds.map((id) => sql`${id}`), sql`, `)})`
    ),
    columns: { linkedEntityId: true },
  })
  const hasEvidence = new Set(evidenceDocs.map((d) => d.linkedEntityId))
  return orders.filter((co) => !hasEvidence.has(co.id))
    .map((co) => ({ id: co.id, detail: `CO-${co.number} was approved with no evidence document attached to it`, recordType: "change_order" as const }))
}

// ─────────────────────────────────────────────────────────────────────────
// #28 -- a work-progress entry whose percentComplete is LOWER than the
// immediately preceding entry for the same activity -- cumulative progress
// can only ever go up; a decrease is a real data-entry error the software
// should catch, not the AI's judgment call.
// ─────────────────────────────────────────────────────────────────────────
export async function findProgressRegressions(db: TenantDb, orgId: string, projectId: string): Promise<ExceptionRecord[]> {
  const entries = await db.query.constructionWorkProgressEntries.findMany({
    where: and(eq(constructionWorkProgressEntries.orgId, orgId), eq(constructionWorkProgressEntries.projectId, projectId), eq(constructionWorkProgressEntries.entryBasis, "SNAPSHOT")),
    columns: { id: true, activityId: true, entryDate: true, percentComplete: true, createdAt: true },
    // Ordered IN POSTGRES -- entry date, then created_at, then id (fixed
    // 2026-09-30, found by the live-data oracle). Two real defects in the old
    // JS re-sort: (1) no final tie-break -- on the real Oakwood project five
    // SNAPSHOT entries for one activity and day share the SAME created_at to
    // the microsecond (one transaction), so their order, and whether "40%
    // after 50%" was reported, depended on the order the database happened to
    // return rows (the same data read 3 regressions one time, 2 another);
    // (2) a JS Date keeps only MILLISECONDS, so two entries created within
    // one millisecond lost their real order. Postgres now orders at full
    // microsecond precision and breaks exact ties by id, deterministically --
    // for entries saved in the same instant, "later" is not recorded anywhere,
    // so id order is the stated, repeatable convention.
    // Row order within each activity below is exactly this ORDER BY.
    orderBy: [asc(constructionWorkProgressEntries.entryDate), asc(constructionWorkProgressEntries.createdAt), asc(constructionWorkProgressEntries.id)],
  })
  const byActivity = new Map<string, typeof entries>()
  for (const e of entries) byActivity.set(e.activityId, [...(byActivity.get(e.activityId) ?? []), e])
  const out: ExceptionRecord[] = []
  for (const sorted of byActivity.values()) {
    for (let i = 1; i < sorted.length; i++) {
      if (Number(sorted[i].percentComplete) < Number(sorted[i - 1].percentComplete)) {
        out.push({ id: sorted[i].id, detail: `Progress entry ${sorted[i].entryDate} reports ${sorted[i].percentComplete}%, lower than the ${sorted[i - 1].percentComplete}% already reported on ${sorted[i - 1].entryDate}`, recordType: "work_progress_entry" })
      }
    }
  }
  return out
}

// ─────────────────────────────────────────────────────────────────────────
// THE 28-ITEM REPORT, one project at a time. Sequential, not Promise.all,
// same pool-contention reasoning as boq-analysis-service.ts's listOrgAnalysis
// (this whole function runs inside ONE withTenantContext transaction/
// connection -- Promise.all here would either serialize on the wire anyway
// or, if changed to give each detector its own withTenantContext, reopen
// the nested-transaction/pool-exhaustion risk class CLAUDE.md's R74/R75
// sections document; it would not make this faster).
//
// REAL FIX for the 60s+ timeouts this route hit in production (2026-09-20/21,
// see ai-os/boss/ACTIVE-CLAIMS.yaml) was NOT concurrency -- it was that 6 of
// the 24 detectors below did 1-3 extra DB round-trips PER ROW (a real N+1),
// which is what actually scaled with the demo project's real data volume.
// Each was rewritten to a constant, N-independent number of batched
// IN-clause queries: findApprovedChangeOrdersNeverBilled (#2),
// findOldDrawingProgress (#4), findWorkWithoutApprovedBoq (#7),
// findProgressNeverBilled (#9), findLateOrDuplicateMaterial's "late" half
// (#19), findMismatchedSubcontractorInvoices (#23). See each function's own
// comment for what changed. The sequential CALL ORDER between detectors is
// unchanged -- only each detector's OWN internal round-trip count dropped.
// ─────────────────────────────────────────────────────────────────────────
export async function getProjectExceptions(ctx: ExceptionsContext, projectId: string): Promise<ExceptionCheck[]> {
  return withTenantContext({ orgId: ctx.orgId }, (db) => getProjectExceptionsWithDb(db, ctx, projectId))
}

/**
 * The same 28-item report over a db handle the caller already holds -- the
 * established `*WithDb` escape hatch (isBranchEnabledForOrgWithDb /
 * computeUserChainUsageScoresWithDb precedent, CLAUDE.md R74) so a caller
 * already inside a withTenantContext block never nests a second one. Added
 * 2026-09-30 so construction-exceptions-service.test.ts can run the REAL
 * aggregator, every detector's real drizzle WHERE clause included, against a
 * real Postgres (PGlite loaded from scripts/verify/fixtures/construction-
 * exceptions-service.base.sql) -- the gap U22_REQUIREMENT_CHECKS.md finding 1
 * recorded for the fake-db tests.
 */
export async function getProjectExceptionsWithDb(db: TenantDb, ctx: ExceptionsContext, projectId: string, hooks?: { onStuckApprovals?: StuckApprovalsAlert }): Promise<ExceptionCheck[]> {
  const project = await db.query.projects.findFirst({ where: and(eq(projects.id, projectId), eq(projects.orgId, ctx.orgId)) })
  if (!project) throw new ServiceError("Project not found", 404)

  const checks: Array<{ item: number; title: string; formula: string; records: ExceptionRecord[] }> = []
  const push = (item: number, title: string, formula: string, records: ExceptionRecord[]) => checks.push({ item, title, formula, records })

  const diaryGap = await findDiaryWithoutProgressEntry(db, ctx.orgId, projectId)
  push(1, "Extra work done, never captured", "Site diary records work done on a date with no matching work-progress entry", diaryGap)
  push(8, "Work happened not captured", "Same detector as #1: a diary entry with no matching progress entry", diaryGap)

  push(2, "Extra work done, never billed", "An approved change order (cost impact != 0) linked to a BOQ revision with zero interim bills ever raised against it", await findApprovedChangeOrdersNeverBilled(db, ctx.orgId, projectId))
  push(3, "Site builds from the drawing but not confirmed", "Work-progress entry names a drawing with no confirmation recorded", await findUnconfirmedDrawingProgress(db, ctx.orgId, projectId))
  push(4, "Site builds from the old drawing", "Work-progress entry's named drawing is not the latest version", await findOldDrawingProgress(db, ctx.orgId, projectId))
  push(5, "Approvals stuck", `Change order pending_approval for over ${STUCK_APPROVAL_DAYS} days with no decision`, await findStuckApprovals(db, ctx.orgId, projectId, hooks?.onStuckApprovals))
  push(6, "Wrong approval given", "Change order approved by the same person who requested it", await findSelfApprovedChangeOrders(db, ctx.orgId, projectId))
  push(7, "Work without approval happened", "Work-progress entry recorded against a BOQ line whose BOQ was never approved, or dated before that BOQ's approval date", await findWorkWithoutApprovedBoq(db, ctx.orgId, projectId))
  push(9, "Work happened not billed", "BOQ line with logged progress but zero interim-bill line items ever raised", await findProgressNeverBilled(db, ctx.orgId, projectId))
  push(10, "Work disputed with vendor", "Any construction_vendor_disputes row with status='open'", await findOpenVendorDisputes(db, ctx.orgId, projectId))
  push(11, "Work disputed by customer", "Any open construction_customer_complaints row with category='work_dispute'", await findOpenCustomerComplaints(db, ctx.orgId, projectId, "work_dispute"))
  push(12, "Customer complained", "Any open construction_customer_complaints row, any category", await findOpenCustomerComplaints(db, ctx.orgId, projectId))

  const newBoqs = await findNewBoqRevisions(db, ctx.orgId, projectId)
  push(13, "New scope of work decided", "A BOQ revision exists (parentBoqId set) -- this product's own record of a scope decision", newBoqs)
  push(14, "New BOQ decided", "Same detector as #13: BOQ IS this product's record of scope (R-96)", newBoqs)

  const noCustomerApproval = await findBoqWithoutCustomerApproval(db, ctx.orgId, projectId)
  push(15, "Approval from customer on new scope of work", "BOQ internally approved with no customerApprovedAt on record (inverted: flags the MISSING approval)", noCustomerApproval)
  push(16, "Approval from customer on new BOQ", "Same detector as #15", noCustomerApproval)

  push(17, "Approvals given without comparing scope of work and BOQ", "Change order approved with no BOQ revision ever linked to it", await findApprovalsWithoutBoqComparison(db, ctx.orgId, projectId))

  const materialNoLine = await findMaterialWithoutBoqLine(db, ctx.orgId, projectId)
  push(18, "Material ordered without scope of work and BOQ", "Material issue with no boqLineItemId recorded", materialNoLine)
  push(19, "Material ordered twice, or late", "Same material re-issued within a short window, or issued after progress on its activity had already started", await findLateOrDuplicateMaterial(db, ctx.orgId, projectId))

  const missingDiaries = await findMissingDailyReports(db, ctx.orgId, projectId)
  push(20, "The daily report never arrives", "A calendar day inside the project's active date range with no site diary filed", missingDiaries)
  push(26, "The user forgets", "Same detector as #20: a missed daily report", missingDiaries)

  push(21, "Manpower on paper, payroll disputes", "Labour roster entry with no linked employee profile -- cannot be reconciled against payroll", await findUnlinkedRoster(db, ctx.orgId, projectId))
  push(22, "Multiple versions of the BOQ -- which one is final, which is worked upon", "A BOQ revision chain violation (an approved BOQ with an approved earlier revision anywhere up its own chain)", await findAmbiguousBoqVersions(db, ctx.orgId, projectId))
  push(23, "Subcontractor invoices don't match the work", "The total invoiced by subcontractors against a BOQ line (non-cancelled invoices) exceeds that line's cumulative billed-to-customer amount", await findMismatchedSubcontractorInvoices(db, ctx.orgId, projectId))

  // #24 is a SINGLE owner-facing item answered by TWO different detectors
  // (unlike the shared-detector pairs above, which are the opposite: ONE
  // detector reused under TWO DIFFERENT owner item numbers). Both results
  // are merged into one push under item 24 -- fixed 2026-09-21 after a
  // real bug where this used to push(24, ...) TWICE, producing 29 array
  // entries instead of the documented 28 (each detector's own records
  // keep their own `detail` text, so a reader can still tell "overdue
  // snag" flags apart from "retention still held" flags within the one
  // merged item).
  push(24, "Snags lost, retention held", "Overdue, not-yet-verified-closed punch list items, OR retention still held on an interim bill despite every snag (at least one on record) being verified closed", [
    ...await findOverdueSnags(db, ctx.orgId, projectId),
    ...await findRetentionHeldDespiteSnagsClosed(db, ctx.orgId, projectId),
  ])

  push(25, "The user decides from memory", "Change order approved with no evidence document attached", await findApprovalsWithoutEvidence(db, ctx.orgId, projectId))
  push(27, "The user doesn't remember", "Same detector as #18: material issued with no BOQ line recorded", materialNoLine)
  push(28, "The user reports wrong but it should be caught by software", "A work-progress entry's percentComplete is lower than the immediately preceding one for the same activity", await findProgressRegressions(db, ctx.orgId, projectId))

  return checks.map((c) => ({ item: c.item, title: c.title, formula: c.formula, records: c.records, count: c.records.length, flagged: c.records.length > 0 }))
}
