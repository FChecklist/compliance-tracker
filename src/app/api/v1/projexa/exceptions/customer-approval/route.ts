// Phase 2 (EXC-ITEM-15 and EXC-ITEM-16): REST write for recordCustomerApproval (construction-exception-capture-service.ts),
// which was AI-only. It records the CUSTOMER's approval of an internally approved BOQ, with a project document as
// evidence. The organisation comes from the session and the recorded person from the acting-person guard; neither is ever
// read from the body. Role floor: manager, because this attests a fact on the customer's behalf.
import { NextRequest, NextResponse } from "next/server"
import { requireAuthOrApiKey, requireRoleOrScope, requireActingPerson } from "@/lib/supabase/auth-guard"
import { recordCustomerApproval, ServiceError } from "@/lib/services/construction-exception-capture-service"

export async function POST(request: NextRequest) {
  const ctx = await requireAuthOrApiKey(request)
  if (ctx.response) return ctx.response
  const roleErr = requireRoleOrScope(ctx, "manager", "write")
  if (roleErr) return roleErr
  if (!ctx.orgId) return NextResponse.json({ error: "No organisation on this account" }, { status: 400 })

  try {
    const body = await request.json()
    const { acting, error: actingError } = await requireActingPerson(request, ctx, body)
    if (actingError) return actingError
    const result = await recordCustomerApproval({ orgId: ctx.orgId, userId: acting.person.id }, body)
    return NextResponse.json(result, { status: 201 })
  } catch (error) {
    if (error instanceof ServiceError) return NextResponse.json({ error: error.message }, { status: error.status })
    console.error("v1 projexa exceptions customer-approval error:", error)
    return NextResponse.json({ error: "Failed to record the customer approval" }, { status: 500 })
  }
}
