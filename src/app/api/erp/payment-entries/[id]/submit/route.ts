import { NextResponse } from "next/server"
import { requireAuth } from "@/lib/supabase/auth-guard"
import { submitPaymentEntry, ServiceError } from "@/lib/services/erp-payment-entries-service"

// No webhook delivery here by design (Owner directive, 2026-07-16): this
// module explicitly stays clear of anything that reads as payment-gateway
// or real-money-movement infrastructure, unlike the sibling
// erp_journal_entry/erp_purchase_requisition submit routes which do fire
// this codebase's generic ERP webhook on their own equivalent events.
export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { response, dbUser, orgId } = await requireAuth()
  if (response) return response
  if (!orgId || !dbUser) return NextResponse.json({ error: "No organisation found" }, { status: 400 })

  try {
    const { id } = await params
    const result = await submitPaymentEntry({ orgId, userId: dbUser.id, dbUser }, id)
    return NextResponse.json(result)
  } catch (error) {
    if (error instanceof ServiceError) return NextResponse.json({ error: error.message }, { status: error.status })
    console.error("Payment entry submit error:", error)
    return NextResponse.json({ error: "Failed to submit payment entry" }, { status: 500 })
  }
}
