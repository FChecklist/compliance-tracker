// VERIDIAN Review Framework remediation, Wave B (2026-07-16):
// control/CONTROLLER.yaml REVIEW-FRAMEWORK-01, ai-os/boss/ACTIVE-CLAIMS.yaml.
// erp_payment_entries has existed since Wave 49 (schema.ts) with zero
// service/API/UI consumer anywhere in this codebase. Owner's explicit
// directive: wire it up with a real internal maker-checker approval
// workflow -- someone records a payment entry, a DIFFERENT person with
// approval authority approves or rejects it before it's "confirmed" --
// reusing the Wave 51 shared Approval Workflow Engine
// (approval-workflow-service.ts) the exact same way erp_journal_entry
// (erp-accounting-service.ts's submitJournalEntry) and
// erp_purchase_requisition (erp-procurement-workflow-service.ts's
// submitPurchaseRequisition) already do, per that engine's own design goal
// of being adopted by future modules without inventing a ninth approval
// mechanism.
//
// Explicitly OUT OF SCOPE (Owner directive, 2026-07-16): no payment-gateway
// integration, no webhook/callback handling, nothing that implies real
// money movement. This is purely (a) recording a payment entry and (b)
// routing it through an internal approval workflow before it's considered
// confirmed. journalEntryId stays reserved/nullable for a possible future
// GL-posting wire-up -- not touched by this wave.
//
// Unlike the two existing consumers of the shared engine, Payment Entries
// need a first-class 'rejected' status AND a resubmit path -- Owner
// explicitly asked for "rejected entries can be resubmitted" as a real,
// tested business rule. See schema.ts's erpPaymentEntryStatusEnum comment
// for why a dedicated enum was introduced instead of reusing
// erpJournalEntryStatusEnum.
import { erpPaymentEntries, erpCustomers, erpSuppliers, erpBankAccounts, approvalWorkflowInstances, users } from "@/lib/db"
import { withTenantContext, type TenantDb } from "@/lib/db/tenant-scoped"
import { and, eq, sql, gte, lte } from "drizzle-orm"
import { ServiceError } from "./compliance-service"
export { ServiceError }
import { startApprovalWorkflow, isSelfApproval } from "./approval-workflow-service"
import { logActivity } from "@/lib/audit"
import { requireErpEnabled } from "./erp-enablement-service"

export type ErpContext = { orgId: string; userId: string; dbUser: typeof users.$inferSelect }

export type PaymentEntryInput = {
  paymentType: "receive" | "pay"
  partyType: "customer" | "supplier"
  partyId: string
  paidAmount?: number
  receivedAmount?: number
  bankAccountId?: string
  referenceNo?: string
  referenceDate?: string
  postingDate: string
}

type PaymentEntryRow = typeof erpPaymentEntries.$inferSelect
export type PaymentEntryStatus = PaymentEntryRow["status"]

/** Pure -- pay entries move by paidAmount, receive entries by receivedAmount. Exported so the approval-condition wiring (entityData) can be unit-tested without a DB. */
export function amountFor(entry: Pick<PaymentEntryRow, "paymentType" | "paidAmount" | "receivedAmount">): number {
  return entry.paymentType === "pay" ? Number(entry.paidAmount) : Number(entry.receivedAmount)
}

// The 3 state-machine guards below are pure and exported specifically so
// they're unit-testable without touching withTenantContext/a live DB, per
// this repo's own established testing convention (see
// approval-workflow-service.test.ts's header note). Each throws the exact
// ServiceError the route layer already knows how to translate into an HTTP
// status, so the real functions below are one-line callers, not duplicate
// logic.

/** Only a draft entry can be submitted for its first round of approval. */
export function assertCanSubmit(status: PaymentEntryStatus): void {
  if (status !== "draft") throw new ServiceError("Only draft entries can be submitted for approval", 409)
}

/**
 * Owner's explicit business rule: a rejected entry can be resubmitted for a
 * fresh round of approval -- but ONLY from 'rejected'. A draft has never
 * been rejected (use assertCanSubmit); an already-submitted/approved/
 * cancelled entry has no business being resubmitted.
 */
export function assertCanResubmit(status: PaymentEntryStatus): void {
  if (status !== "rejected") throw new ServiceError("Only rejected entries can be resubmitted", 409)
}

/** A maker can withdraw an entry before or after a rejection, but never once it's live in a workflow or already finalized. */
export function assertCanCancel(status: PaymentEntryStatus): void {
  if (status !== "draft" && status !== "rejected") throw new ServiceError("Only draft or rejected entries can be cancelled", 409)
}

async function assertPartyExists(db: TenantDb, orgId: string, partyType: "customer" | "supplier", partyId: string) {
  if (partyType === "customer") {
    const customer = await db.query.erpCustomers.findFirst({ where: and(eq(erpCustomers.id, partyId), eq(erpCustomers.orgId, orgId)) })
    if (!customer) throw new ServiceError("Customer not found", 404)
  } else {
    const supplier = await db.query.erpSuppliers.findFirst({ where: and(eq(erpSuppliers.id, partyId), eq(erpSuppliers.orgId, orgId)) })
    if (!supplier) throw new ServiceError("Supplier not found", 404)
  }
}

export type PaymentEntryListFilters = { status?: string; paymentType?: string; partyType?: string; partyId?: string; fromDate?: string; toDate?: string; page?: number; limit?: number }

export async function listPaymentEntries(ctx: { orgId: string }, filters: PaymentEntryListFilters = {}) {
  await requireErpEnabled(ctx.orgId)
  const page = Math.max(1, filters.page ?? 1)
  const limit = Math.min(200, Math.max(1, filters.limit ?? 25))
  const offset = (page - 1) * limit

  return withTenantContext({ orgId: ctx.orgId }, async (db) => {
    const conditions = [eq(erpPaymentEntries.orgId, ctx.orgId)]
    if (filters.status) conditions.push(eq(erpPaymentEntries.status, filters.status as PaymentEntryRow["status"]))
    if (filters.paymentType) conditions.push(eq(erpPaymentEntries.paymentType, filters.paymentType as PaymentEntryRow["paymentType"]))
    if (filters.partyType) conditions.push(eq(erpPaymentEntries.partyType, filters.partyType as PaymentEntryRow["partyType"]))
    if (filters.partyId) conditions.push(eq(erpPaymentEntries.partyId, filters.partyId))
    if (filters.fromDate) conditions.push(gte(erpPaymentEntries.postingDate, filters.fromDate))
    if (filters.toDate) conditions.push(lte(erpPaymentEntries.postingDate, filters.toDate))
    const where = and(...conditions)

    const [entries, [{ count }]] = await Promise.all([
      db.query.erpPaymentEntries.findMany({ where, orderBy: (t, { desc }) => desc(t.createdAt), limit, offset }),
      db.select({ count: sql<number>`count(*)::int` }).from(erpPaymentEntries).where(where),
    ])

    return { entries, total: count, page, limit, totalPages: Math.ceil(count / limit) }
  })
}

async function getPaymentEntryRaw(ctx: { orgId: string }, id: string): Promise<PaymentEntryRow> {
  return withTenantContext({ orgId: ctx.orgId }, async (db) => {
    const entry = await db.query.erpPaymentEntries.findFirst({ where: and(eq(erpPaymentEntries.id, id), eq(erpPaymentEntries.orgId, ctx.orgId)) })
    if (!entry) throw new ServiceError("Payment entry not found", 404)
    return entry
  })
}

/**
 * Full detail view: the entry itself plus its complete approval trail (every
 * workflow instance ever started for it -- there can be more than one across
 * a reject -> resubmit cycle -- each with its ordered steps and every
 * individual approve/reject decision, who made it, and when). This is the
 * "audit trail of who approved/rejected and when" the Owner asked for,
 * surfaced without duplicating any of that data onto the payment entry row
 * itself (only the latest decision's reason is denormalized there, for the
 * maker's own quick reference -- see rejectionReason on the schema).
 */
export async function getPaymentEntry(ctx: { orgId: string }, id: string) {
  await requireErpEnabled(ctx.orgId)
  const entry = await getPaymentEntryRaw(ctx, id)
  const approvalTrail = await withTenantContext({ orgId: ctx.orgId }, async (db) => {
    return db.query.approvalWorkflowInstances.findMany({
      where: and(eq(approvalWorkflowInstances.orgId, ctx.orgId), eq(approvalWorkflowInstances.entityType, "erp_payment_entry"), eq(approvalWorkflowInstances.entityId, id)),
      with: {
        steps: {
          orderBy: (t, { asc }) => asc(t.stepOrder),
          with: { approvals: { orderBy: (t, { asc }) => asc(t.createdAt), with: { approvedBy: { columns: { id: true, name: true, email: true } } } } },
        },
      },
      orderBy: (t, { desc }) => desc(t.createdAt),
    })
  })
  return { ...entry, approvalTrail }
}

export async function createPaymentEntry(ctx: ErpContext, input: PaymentEntryInput) {
  await requireErpEnabled(ctx.orgId)
  if (!input.paymentType) throw new ServiceError("paymentType is required", 400)
  if (!input.partyType) throw new ServiceError("partyType is required", 400)
  if (!input.partyId) throw new ServiceError("partyId is required", 400)
  if (!input.postingDate) throw new ServiceError("postingDate is required", 400)

  const amount = input.paymentType === "pay" ? input.paidAmount : input.receivedAmount
  if (!(Number(amount) > 0)) {
    throw new ServiceError(`${input.paymentType === "pay" ? "paidAmount" : "receivedAmount"} must be a positive number`, 400)
  }

  return withTenantContext({ orgId: ctx.orgId, userId: ctx.userId }, async (db) => {
    await assertPartyExists(db, ctx.orgId, input.partyType, input.partyId)

    if (input.bankAccountId) {
      const bank = await db.query.erpBankAccounts.findFirst({ where: and(eq(erpBankAccounts.id, input.bankAccountId), eq(erpBankAccounts.orgId, ctx.orgId)) })
      if (!bank) throw new ServiceError("Bank account not found", 404)
    }

    const [entry] = await db.insert(erpPaymentEntries).values({
      orgId: ctx.orgId,
      paymentType: input.paymentType,
      partyType: input.partyType,
      partyId: input.partyId,
      paidAmount: (input.paidAmount ?? 0).toString(),
      receivedAmount: (input.receivedAmount ?? 0).toString(),
      bankAccountId: input.bankAccountId,
      referenceNo: input.referenceNo,
      referenceDate: input.referenceDate,
      postingDate: input.postingDate,
      createdById: ctx.userId,
    }).returning()

    await logActivity({ tx: db, orgId: ctx.orgId, dbUser: ctx.dbUser, action: "erp_payment_entry.created", entityType: "erp_payment_entry", entityId: entry.id })
    return entry
  })
}

/**
 * Shared submit/resubmit mechanics: starts a fresh approval-workflow
 * instance if the org has one configured for 'erp_payment_entry'. No
 * instance (no workflow configured) means auto-approved immediately --
 * matching the exact no-approval-configured default every other consumer of
 * this shared engine already establishes (submitJournalEntry,
 * submitPurchaseRequisition) -- an org that wants a real human gate must
 * configure a workflow definition via POST /api/approval-workflows
 * (entityType: 'erp_payment_entry'); until it does, this behaves like a
 * document with no approval step at all, same as every other module today.
 */
async function transitionToSubmitted(ctx: ErpContext, entry: PaymentEntryRow) {
  const instance = await startApprovalWorkflow(ctx, {
    entityType: "erp_payment_entry",
    entityId: entry.id,
    entityData: { amount: amountFor(entry), paidAmount: Number(entry.paidAmount), receivedAmount: Number(entry.receivedAmount) },
  })

  return withTenantContext({ orgId: ctx.orgId, userId: ctx.userId }, async (db) => {
    if (!instance) {
      const [updated] = await db.update(erpPaymentEntries)
        .set({ status: "approved", submittedAt: new Date(), decidedAt: new Date(), rejectionReason: null })
        .where(eq(erpPaymentEntries.id, entry.id)).returning()
      await logActivity({ tx: db, orgId: ctx.orgId, dbUser: ctx.dbUser, action: "erp_payment_entry.approved", entityType: "erp_payment_entry", entityId: entry.id })
      return { ...updated, pendingApproval: false }
    }

    const [updated] = await db.update(erpPaymentEntries)
      .set({ status: "submitted", submittedAt: new Date(), rejectionReason: null })
      .where(eq(erpPaymentEntries.id, entry.id)).returning()
    await logActivity({ tx: db, orgId: ctx.orgId, dbUser: ctx.dbUser, action: "erp_payment_entry.submitted", entityType: "erp_payment_entry", entityId: entry.id })
    return { ...updated, pendingApproval: true, approvalInstanceId: instance.id }
  })
}

/** Submits a draft payment entry for approval (or immediate auto-approval if no workflow is configured). */
export async function submitPaymentEntry(ctx: ErpContext, id: string) {
  await requireErpEnabled(ctx.orgId)
  const entry = await getPaymentEntryRaw(ctx, id)
  assertCanSubmit(entry.status)
  return transitionToSubmitted(ctx, entry)
}

/**
 * Re-submits a rejected entry for a fresh round of approval -- the state
 * machine rule Owner explicitly asked for. Only 'rejected' entries qualify
 * (a 409 otherwise, matching submitPaymentEntry's own draft-only guard);
 * this starts a brand-new workflow instance rather than reusing the
 * rejected one, so the resulting approval trail shows both the original
 * rejection and the new decision as separate, honest history instead of
 * overwriting what happened.
 */
export async function resubmitPaymentEntry(ctx: ErpContext, id: string) {
  await requireErpEnabled(ctx.orgId)
  const entry = await getPaymentEntryRaw(ctx, id)
  assertCanResubmit(entry.status)
  return transitionToSubmitted(ctx, entry)
}

/** Draft entries a maker changed their mind on -- mirrors the cancel option every other draft-only ERP document in this codebase offers. */
export async function cancelPaymentEntry(ctx: ErpContext, id: string) {
  await requireErpEnabled(ctx.orgId)
  const entry = await getPaymentEntryRaw(ctx, id)
  assertCanCancel(entry.status)
  return withTenantContext({ orgId: ctx.orgId, userId: ctx.userId }, async (db) => {
    const [updated] = await db.update(erpPaymentEntries).set({ status: "cancelled" }).where(eq(erpPaymentEntries.id, id)).returning()
    await logActivity({ tx: db, orgId: ctx.orgId, dbUser: ctx.dbUser, action: "erp_payment_entry.cancelled", entityType: "erp_payment_entry", entityId: id })
    return updated
  })
}

/** Called from the approval-decide route once a payment entry's workflow instance reaches 'approved'. */
export async function markPaymentEntryApprovedFromApproval(ctx: { orgId: string; userId: string; dbUser: typeof users.$inferSelect }, id: string) {
  await requireErpEnabled(ctx.orgId)
  return withTenantContext({ orgId: ctx.orgId, userId: ctx.userId }, async (db) => {
    const [updated] = await db.update(erpPaymentEntries)
      .set({ status: "approved", decidedAt: new Date() })
      .where(and(eq(erpPaymentEntries.id, id), eq(erpPaymentEntries.orgId, ctx.orgId))).returning()
    if (!updated) throw new ServiceError("Payment entry not found", 404)
    await logActivity({ tx: db, orgId: ctx.orgId, dbUser: ctx.dbUser, action: "erp_payment_entry.approved", entityType: "erp_payment_entry", entityId: id })
    return updated
  })
}

/** Called from the approval-decide route once a payment entry's workflow instance reaches 'rejected'. `reason` is the deciding approver's comment. */
export async function markPaymentEntryRejectedFromApproval(ctx: { orgId: string; userId: string; dbUser: typeof users.$inferSelect }, id: string, reason?: string) {
  await requireErpEnabled(ctx.orgId)
  return withTenantContext({ orgId: ctx.orgId, userId: ctx.userId }, async (db) => {
    const [updated] = await db.update(erpPaymentEntries)
      .set({ status: "rejected", decidedAt: new Date(), rejectionReason: reason ?? null })
      .where(and(eq(erpPaymentEntries.id, id), eq(erpPaymentEntries.orgId, ctx.orgId))).returning()
    if (!updated) throw new ServiceError("Payment entry not found", 404)
    await logActivity({ tx: db, orgId: ctx.orgId, dbUser: ctx.dbUser, action: "erp_payment_entry.rejected", entityType: "erp_payment_entry", entityId: id, details: reason })
    return updated
  })
}

// Re-exported so the approval-decide route's dispatch (and this service's
// own tests) can flag the same-user-approving-their-own-submission case
// with a payment-entries-scoped wrapper, without duplicating
// isSelfApproval's own logic.
export { isSelfApproval }
