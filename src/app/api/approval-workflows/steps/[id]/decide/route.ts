import { NextResponse } from "next/server"
import { requireAuth } from "@/lib/supabase/auth-guard"
import { decideApprovalStep, ServiceError } from "@/lib/services/approval-workflow-service"
import { markJournalEntrySubmittedFromApproval } from "@/lib/services/erp-accounting-service"
import { markPurchaseRequisitionApprovedFromApproval } from "@/lib/services/erp-procurement-workflow-service"
import { markPaymentEntryApprovedFromApproval, markPaymentEntryRejectedFromApproval } from "@/lib/services/erp-payment-entries-service"

// Entity-specific "on approved" dispatch, kept at the route layer rather
// than inside the generic engine so approval-workflow-service.ts stays
// entity-agnostic -- any future module that adopts this engine adds one
// case here, not a new branch inside the shared service. Wave 55 added the
// second real consumer (erp_purchase_requisition) to prove this generalizes.
async function onWorkflowApproved(ctx: { orgId: string; userId: string; dbUser: Parameters<typeof markJournalEntrySubmittedFromApproval>[0]['dbUser'] }, entityType: string, entityId: string) {
  if (entityType === "erp_journal_entry") {
    await markJournalEntrySubmittedFromApproval(ctx, entityId)
  } else if (entityType === "erp_purchase_requisition") {
    await markPurchaseRequisitionApprovedFromApproval(ctx, entityId)
  } else if (entityType === "erp_payment_entry") {
    await markPaymentEntryApprovedFromApproval(ctx, entityId)
  }

  // Wave 58: fire an ERP webhook once the workflow-gated entity actually
  // finalizes, mirroring the same-event no-workflow-configured path.
  // Review Framework Wave B: erp_payment_entry is deliberately EXCLUDED from
  // this dispatch -- Owner's explicit no-payment-gateway/no-webhook-code
  // directive for that feature, even though this mechanism is generic
  // ERP-event delivery (not a payment gateway itself).
  try {
    const { deliverWebhook } = await import("@/lib/webhook-deliver")
    if (entityType === "erp_journal_entry") await deliverWebhook(ctx.orgId, "erp_journal_entry.submitted", { journalEntryId: entityId })
    else if (entityType === "erp_purchase_requisition") await deliverWebhook(ctx.orgId, "erp_purchase_requisition.approved", { requisitionId: entityId })
  } catch (webhookError) {
    console.error("Webhook delivery error (non-fatal):", webhookError)
  }
}

// Review Framework Wave B: the first real "on rejected" dispatch this route
// has needed -- erp_journal_entry/erp_purchase_requisition never wired one
// (a rejection today just leaves those two documents stuck in 'draft'
// forever, an existing gap out of scope for this wave). Payment Entries are
// the first entity that needs the rejection reason threaded back to the
// entity itself, so the maker can see why without joining the workflow
// tables, and so it can be resubmitted.
async function onWorkflowRejected(ctx: { orgId: string; userId: string; dbUser: Parameters<typeof markJournalEntrySubmittedFromApproval>[0]['dbUser'] }, entityType: string, entityId: string, reason?: string) {
  if (entityType === "erp_payment_entry") {
    await markPaymentEntryRejectedFromApproval(ctx, entityId, reason)
  }
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { response, dbUser, orgId } = await requireAuth()
  if (response) return response
  if (!orgId || !dbUser) return NextResponse.json({ error: "No organisation found" }, { status: 400 })

  try {
    const { id } = await params
    const { decision, comment } = await request.json()
    if (decision !== "approved" && decision !== "rejected") {
      return NextResponse.json({ error: "decision must be 'approved' or 'rejected'" }, { status: 400 })
    }

    const result = await decideApprovalStep({ orgId, userId: dbUser.id, dbUser }, id, decision, comment)

    if (result.instanceStatus === "approved") {
      await onWorkflowApproved({ orgId, userId: dbUser.id, dbUser }, result.entityType, result.entityId)
    } else if (result.instanceStatus === "rejected") {
      await onWorkflowRejected({ orgId, userId: dbUser.id, dbUser }, result.entityType, result.entityId, comment)
    }

    return NextResponse.json(result)
  } catch (error) {
    if (error instanceof ServiceError) return NextResponse.json({ error: error.message }, { status: error.status })
    console.error("Approval decision error:", error)
    return NextResponse.json({ error: "Failed to record approval decision" }, { status: 500 })
  }
}
