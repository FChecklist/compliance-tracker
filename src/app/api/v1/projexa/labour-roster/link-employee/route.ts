// Phase 2 (EXC-ITEM-21): REST door for linkRosterEmployee (construction-exception-capture-service.ts), which was AI-only. It ties
// one labour-roster row of a project to an employee profile of the organisation so attendance can be reconciled with payroll.
// The organisation comes from the session and the recorded person from the acting-person guard; neither is read from the
// body. A roster row already linked to another employee is refused 409 by the service, never silently re-pointed.
import { NextRequest, NextResponse } from "next/server"
import { requireAuthOrApiKey, requireRoleOrScope, requireActingPerson } from "@/lib/supabase/auth-guard"
import { linkRosterEmployee, ServiceError } from "@/lib/services/construction-exception-capture-service"

export async function POST(request: NextRequest) {
  const ctx = await requireAuthOrApiKey(request)
  if (ctx.response) return ctx.response
  const roleErr = requireRoleOrScope(ctx, "member", "write")
  if (roleErr) return roleErr
  if (!ctx.orgId) return NextResponse.json({ error: "No organisation on this account" }, { status: 400 })

  try {
    const body = await request.json()
    const { acting, error: actingError } = await requireActingPerson(request, ctx, body)
    if (actingError) return actingError
    const result = await linkRosterEmployee({ orgId: ctx.orgId, userId: acting.person.id }, body)
    return NextResponse.json(result)
  } catch (error) {
    if (error instanceof ServiceError) return NextResponse.json({ error: error.message }, { status: error.status })
    console.error("v1 projexa labour-roster link-employee error:", error)
    return NextResponse.json({ error: "Failed to link the employee" }, { status: 500 })
  }
}
