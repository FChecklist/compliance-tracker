// Point 138: VERIDIAN's own Work Progress Report PDF -- point 117 (projexa)
// has been waiting on this; there was nothing to relay because this
// endpoint didn't exist. Modeled on meeting-minutes-pdf.ts's shape (a pure
// function over a plain data object, returning ArrayBuffer, independently
// unit-testable without a DB/tenant-context dependency), using
// pdf-generator.ts's shared branded-document helpers the same way
// payroll/payslips/[id]/pdf/route.ts already does.
//
// Computes each BoQ line item's OWN directly-recorded Previous/Current/
// Total-or-Balance progress -- the same base per-line formula projexa's
// work-progress-report.ts's computeLineItemProgress uses (sum of progress
// entries before/within [from, to], amount = qty * rate, percentage = amt /
// this line's own BoQ amount, balance = original BoQ total - total).
// Phase 2 (R-41/R-44/R-45): this file now ALSO ports (does not import)
// projexa's SNAPSHOT percent-only resolution and its weighted parent
// rollup (applyWeightedParentRollup), because the earlier "directly
// recorded only" limitation made a parent show 0% while its sub-tasks had
// real progress. WPR-06 (percentages blank for children) is a display rule
// and is unchanged.
import { createBrandedDocument, drawDocumentHeader, drawSectionLabel, drawFooterNote, pdfToBuffer, autoTable } from "@/lib/pdf-generator"

export type WprPdfLineItem = {
  // R12 point 7 (Option B): already present on getBoq()'s real row (every
  // constructionBoqLineItems select carries `id`), just never declared on
  // this local type before -- same "on the wire, invisible to TypeScript"
  // situation parentLineItemId was in until it got added below. Needed now
  // so computeRows() can match an entry's boq_line_item_id back to this
  // line's own id.
  id: string
  itemCode: string | null
  description: string
  unit: string
  quantity: string | number
  rate: string | number
  amount: string | number
  activityId: string | null
  parentLineItemId: string | null
  // Rate-buildup-derived rate (material+labour+equipment+overhead+profit),
  // when construction-boq-service.ts's getBoq() computed one -- same
  // preference order projexa's own work-progress-report.ts uses
  // (`line.computedRate ?? num(line.rate)`), null when no cost-component
  // fields are set on this line (a plain quoted-rate BoQ item).
  computedRate?: number | null
  // Share of the root ancestor this sub-task represents (F2: child rate =
  // root rate x breakdownPercentage/100). Needed by the parent rollup
  // (R-44/R-45); getBoq()'s real rows already carry it.
  breakdownPercentage?: string | number | null
}
export type WprPdfActivity = { id: string; categoryId: string; name: string }
export type WprPdfCategory = { id: string; name: string }
export type WprPdfEntry = {
  activityId: string
  // R12 point 7 (Option B, drizzle/0315): optional direct link to the BOQ
  // line the progress is actually against -- same field
  // construction_work_progress_entries.boq_line_item_id carries and
  // listProgressEntries() already returns on the wire, just never declared
  // on this local type before. null for every pre-Option-B entry, which
  // keeps matching by activityId exactly as before -- see computeRows()'s
  // preference order.
  boqLineItemId?: string | null
  entryDate: string
  quantityDone: string | number
  // R-41: 'DELTA' (default, additive) or 'SNAPSHOT' (cumulative-to-date
  // percentage that REPLACES rather than adds). Already on the wire from
  // listProgressEntries(); missing is treated as DELTA.
  entryBasis?: "DELTA" | "SNAPSHOT" | string
  percentComplete?: string | number
  createdAt?: string
}

export type WorkProgressReportPdfData = {
  org: { name: string; address: string | null; gstin: string | null }
  projectName: string
  boqTitle: string | null
  from: string
  to: string
  lineItems: WprPdfLineItem[]
  activities: WprPdfActivity[]
  categories: WprPdfCategory[]
  entries: WprPdfEntry[]
  // Point 11's toggle, extended to the printed report -- a static document
  // can't be interactive, so it picks the one reading the caller asked for
  // (?mode= on the route; defaults to "total"). Never both stored, nothing
  // persisted -- computed fresh on every call, same as the screen version.
  mode?: "total" | "balance"
}

function num(v: string | number | null | undefined): number {
  if (v === null || v === undefined) return 0
  const n = typeof v === "number" ? v : Number(v)
  return Number.isFinite(n) ? n : 0
}

function money(n: number): string {
  return n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

export type ComputedRow = {
  code: string
  description: string
  categoryName: string
  isChild: boolean // WPR-06: a hierarchical BoQ sub-task -- percent cells render blank
  // R67 E-18/E-20/E-28 (second-merge fix, both lanes built this
  // independently): the line's own unit and CONTRACTED quantity. Already on
  // every WprPdfLineItem and already read below to compute the balance --
  // projected here so the XLSX export can carry the ordered quantity beside
  // the done quantity without re-deriving it, and so the screen and the
  // export agree.
  //
  // NAMED FOR WHAT IT IS, not poQty. R-244 asks for a "PO Qty" column. There
  // is no purchase-order quantity anywhere in this schema -- construction_
  // boq_line_items has `quantity` and nothing links a BOQ line to a PO line
  // -- so this is the BOQ's own contracted quantity, called that, rather
  // than a made-up figure wearing a PO label. work-progress-report-export.ts
  // (the export this now feeds) reads it as `boqQty`.
  unit: string
  boqQty: number
  rate: number
  contractAmt: number // R46/CONS-03: this line's own contracted value (qty x rate) -- see generateWorkProgressReportPdf's Grand Total note below
  prevQty: number; currentQty: number; thirdQty: number
  prevAmt: number; currentAmt: number; thirdAmt: number
  prevPct: number; currentPct: number; thirdPct: number
}

// Exported (not just used internally) so its Previous/Current/Total-or-
// Balance arithmetic and WPR-06 child-blanking are independently unit-
// testable with real assertions -- byte-level PDF output can only ever
// prove "a document exists," not "the numbers in it are right."
export function computeRows(data: WorkProgressReportPdfData, mode: "total" | "balance"): ComputedRow[] {
  const activitiesById = new Map(data.activities.map((a) => [a.id, a]))
  const categoriesById = new Map(data.categories.map((c) => [c.id, c]))

  const belongs = (e: WprPdfEntry, line: WprPdfLineItem) =>
    e.boqLineItemId ? e.boqLineItemId === line.id : line.activityId !== null && e.activityId === line.activityId
  // R-41: the latest SNAPSHOT (percent-only) reading for a line within a date window.
  const latestSnapshot = (line: WprPdfLineItem, pred: (d: string) => boolean) => {
    const m = data.entries.filter((e) => belongs(e, line) && e.entryBasis === "SNAPSHOT" && pred(e.entryDate))
    if (m.length === 0) return undefined
    return m.reduce((latest, e) => {
      if (e.entryDate !== latest.entryDate) return e.entryDate > latest.entryDate ? e : latest
      return (e.createdAt ?? "") > (latest.createdAt ?? "") ? e : latest
    })
  }

  type Base = { line: WprPdfLineItem; rate: number; qtyTotalBoq: number; amtTotalBoq: number; prevQty: number; currentQty: number; totalQty: number; snapshot: boolean }

  const bases: Base[] = data.lineItems.map((line) => {
    // R45 seq 7 / E-127: reading a CHILD line's own `rate` column directly
    // here (rather than re-deriving root.rate x breakdownPercentage/100) is
    // safe because construction-boq-service.ts's deriveLineItemQuantityAndRate()
    // now enforces, at write time, that a child's stored rate/quantity ARE
    // exactly that derived value (F2/F3) -- not independently entered.
    // Before that fix this line was silently WRONG for any child row whose
    // stored rate hadn't happened to already match (e.g. 0), since nothing
    // enforced the two conventions agreeing. Do not start trusting a raw
    // `rate` column again anywhere this invariant isn't guaranteed.
    const rate = line.computedRate ?? num(line.rate)
    const qtyTotalBoq = num(line.quantity)
    const amtTotalBoq = num(line.amount) || qtyTotalBoq * rate

    // R12 point 7 (Option B): preference-order entry-to-line resolution --
    // an entry carrying boq_line_item_id is claimed EXCLUSIVELY by the line
    // it names (never also falls through to the activityId rule below, for
    // this line or any other -- that would count the same entry twice
    // under two different rules). Only entries with no boq_line_item_id at
    // all still resolve by activityId, exactly as before -- today's
    // behavior, unchanged, for every line/entry that predates Option B. No
    // more `line.activityId ?` guard: a line with no activityId can still
    // have real Option-B entries keyed by boq_line_item_id.
    // R-41: only DELTA entries are additive; SNAPSHOT (percent-only) entries
    // are resolved below, never summed by their (typically 0) quantityDone.
    const matches = data.entries.filter((e) => belongs(e, line) && e.entryBasis !== "SNAPSHOT")
    let prevQty = matches.filter((e) => e.entryDate < data.from).reduce((s, e) => s + num(e.quantityDone), 0)
    let currentQty = matches.filter((e) => e.entryDate >= data.from && e.entryDate <= data.to).reduce((s, e) => s + num(e.quantityDone), 0)

    // R-41 (rule ported from PROJEXA work-progress-report.ts
    // computeLineItemProgress): a line with a SNAPSHOT entry reports the
    // latest cumulative percentage as qty = pct/100 x BoQ qty, REPLACING
    // rather than adding to delta entries.
    const snapTotal = latestSnapshot(line, (d) => d <= data.to)
    if (snapTotal) {
      const snapPrev = latestSnapshot(line, (d) => d < data.from)
      const totalPct = num(snapTotal.percentComplete)
      const prevPct = snapPrev ? num(snapPrev.percentComplete) : 0
      const currentPct = Math.round((totalPct - prevPct) * 100) / 100
      prevQty = (prevPct / 100) * qtyTotalBoq
      currentQty = (currentPct / 100) * qtyTotalBoq
      return { line, rate, qtyTotalBoq, amtTotalBoq, prevQty, currentQty, totalQty: (totalPct / 100) * qtyTotalBoq, snapshot: true }
    }
    return { line, rate, qtyTotalBoq, amtTotalBoq, prevQty, currentQty, totalQty: prevQty + currentQty, snapshot: false }
  })

  // R-44 (rule ported from PROJEXA applyWeightedParentRollup): a parent's
  // progress is the breakdown-weighted sum of its children's, priced at the
  // PARENT's rate. One level of nesting, same as the reference.
  const childrenByParent = new Map<string, Base[]>()
  for (const b of bases) {
    const pid = b.line.parentLineItemId
    if (!pid) continue
    const list = childrenByParent.get(pid) ?? []
    list.push(b)
    childrenByParent.set(pid, list)
  }

  return bases.map((b) => {
    const { line, rate, qtyTotalBoq, amtTotalBoq } = b
    let { prevQty, currentQty, totalQty } = b
    // A SNAPSHOT line's amounts follow its percentage of its own contract amount.
    const unit = b.snapshot && qtyTotalBoq > 0 ? amtTotalBoq / qtyTotalBoq : rate
    let prevAmt = b.prevQty * unit
    let currentAmt = b.currentQty * unit
    let totalAmt = b.totalQty * unit

    const children = childrenByParent.get(line.id)
    // Divergence from the reference, deliberate: a parent is replaced by the
    // rollup only when some child actually has progress; a parent whose own
    // directly-recorded progress exists and whose children have none keeps
    // its own figures instead of being zeroed (existing export fixtures).
    if (children && children.some((c) => c.prevQty !== 0 || c.currentQty !== 0 || c.totalQty !== 0)) {
      const bp = (c: Base) => num(c.line.breakdownPercentage) / 100
      const cumQty = (pick: (c: Base) => number) => children.reduce((s, c) => s + pick(c) * bp(c), 0)
      const cumAmt = (pick: (c: Base) => number) => children.reduce((s, c) => s + pick(c) * (rate * bp(c)), 0)
      prevQty = cumQty((c) => c.prevQty); currentQty = cumQty((c) => c.currentQty); totalQty = cumQty((c) => c.totalQty)
      prevAmt = cumAmt((c) => c.prevQty); currentAmt = cumAmt((c) => c.currentQty); totalAmt = cumAmt((c) => c.totalQty)
    }

    const balanceQty = qtyTotalBoq - totalQty
    const balanceAmt = amtTotalBoq - totalAmt

    const activity = line.activityId ? activitiesById.get(line.activityId) : undefined
    const category = activity ? categoriesById.get(activity.categoryId) : undefined

    const pct = (amt: number) => (amtTotalBoq > 0 ? Math.round((amt / amtTotalBoq) * 10000) / 100 : 0)
    const totalPct = pct(totalAmt)
    const balancePct = pct(balanceAmt)

    return {
      code: line.itemCode ?? "",
      description: line.description,
      categoryName: category?.name ?? "Uncategorized",
      isChild: !!line.parentLineItemId,
      unit: line.unit,
      boqQty: qtyTotalBoq,
      rate, contractAmt: amtTotalBoq,
      prevQty, currentQty, thirdQty: mode === "balance" ? balanceQty : totalQty,
      prevAmt, currentAmt, thirdAmt: mode === "balance" ? balanceAmt : totalAmt,
      prevPct: pct(prevAmt), currentPct: pct(currentAmt), thirdPct: mode === "balance" ? balancePct : totalPct,
    }
  })
}

export function generateWorkProgressReportPdf(data: WorkProgressReportPdfData): ArrayBuffer {
  const mode = data.mode ?? "total"
  const thirdLabel = mode === "balance" ? "Balance" : "Total"

  const doc = createBrandedDocument({ orientation: "l" }) // landscape -- nine data columns need the width
  let y = drawDocumentHeader(doc, {
    orgName: data.org.name,
    orgAddress: data.org.address,
    orgGstin: data.org.gstin,
    documentTitle: "Work Progress Report",
    documentSubtitle: `${data.projectName} · ${data.from} to ${data.to}`,
  })
  y += 16

  if (data.boqTitle) {
    doc.setFontSize(9)
    doc.setTextColor(100, 100, 100)
    doc.setFont("helvetica", "normal")
    doc.text(`BoQ: ${data.boqTitle}`, 32, y)
    y += 18
  }

  const rows = computeRows(data, mode)

  drawSectionLabel(doc, "Scope-wise Progress", 32, y)
  y += 8

  if (rows.length === 0) {
    // Point 138 gate3(c): a project with zero BoQ line items / zero
    // progress entries is a legitimate answer, not an error -- the E-52
    // pattern (conflating "nothing to show" with "something went wrong")
    // has bitten this codebase before. Still a valid PDF, not a 4xx.
    doc.setFont("helvetica", "italic")
    doc.setFontSize(10)
    doc.setTextColor(100, 100, 100)
    doc.text("No BoQ line items with recorded progress for this project in this date range.", 32, y + 14)
    doc.setFont("helvetica", "normal")
    doc.setTextColor(28, 43, 58)
  } else {
    // R46/CONS-03 (confirmed live 2026-08-25): this table used to carry
    // only the progress-breakdown columns and dropped the Rate/Contract Amt
    // figures and Grand Total row the live Report tab and Dashboard both
    // show for the same project -- a genuine, disclosed omission (not a
    // wrong number, an absent one), not this file's original "hierarchical
    // parent rarely receives progress entries itself" limitation noted
    // above (that's about progress amounts, this is about the STATIC
    // contracted value, which every line always has). Rate/Contract Amt
    // are blanked on a child row for the same reason percentages already
    // are (WPR-06): a child's value is already counted inside its parent's
    // Contract Amt (D-3's root-only rollup, the same convention
    // earnedValueReport()'s contractValue and scopeReport()'s totalValue
    // already use) -- showing it again on the child row would visually
    // suggest double the real contract value. Grand Total sums Contract
    // Amt over root lines only for the identical reason.
    const grandTotalContractAmt = rows.filter((r) => !r.isChild).reduce((s, r) => s + r.contractAmt, 0)

    autoTable(doc, {
      startY: y,
      head: [[
        "Code", "Description", "Category", "Rate", "Contract Amt",
        "% Previous", "% Current", `% ${thirdLabel}`,
        "Qty Previous", "Qty Current", `Qty ${thirdLabel}`,
        "Amt Previous", "Amt Current", `Amt ${thirdLabel}`,
      ]],
      body: rows.map((r) => [
        r.code || "—", r.description, r.categoryName,
        r.isChild ? "" : money(r.rate), r.isChild ? "" : money(r.contractAmt),
        r.isChild ? "" : `${r.prevPct}%`, r.isChild ? "" : `${r.currentPct}%`, r.isChild ? "" : `${r.thirdPct}%`,
        money(r.prevQty), money(r.currentQty), money(r.thirdQty),
        money(r.prevAmt), money(r.currentAmt), money(r.thirdAmt),
      ]),
      foot: [["", "", "Grand Total", "", money(grandTotalContractAmt), "", "", "", "", "", "", "", "", ""]],
      margin: { left: 32, right: 32 },
      headStyles: { fillColor: "#1C2B3A", textColor: "#FFFFFF", fontStyle: "bold", fontSize: 8 },
      footStyles: { fillColor: "#F5820A", textColor: "#FFFFFF", fontStyle: "bold", fontSize: 8 },
      styles: { fontSize: 8, cellPadding: 4 },
      columnStyles: {
        3: { halign: "right" }, 4: { halign: "right" }, 5: { halign: "right" },
        6: { halign: "right" }, 7: { halign: "right" }, 8: { halign: "right" },
        9: { halign: "right" }, 10: { halign: "right" }, 11: { halign: "right" }, 12: { halign: "right" }, 13: { halign: "right" },
      },
    })

    const noteY = ((doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? y + 40) + 16
    doc.setFont("helvetica", "italic")
    doc.setFontSize(7.5)
    doc.setTextColor(100, 100, 100)
    doc.text(
      "Percentages, Rate and Contract Amt are shown for parent scope lines only -- a hierarchical BoQ sub-task's own figures are already counted inside its parent's and are left blank here.",
      32, noteY
    )
    doc.setFont("helvetica", "normal")
    doc.setTextColor(28, 43, 58)
  }

  drawFooterNote(doc, "Generated by VERIDIAN AI OS · Work Progress Report")

  return pdfToBuffer(doc)
}
