// Phase 2 (EXC-ITEM-03): REST write for setProgressEntryDrawing (construction-exception-capture-service.ts), which was
// reachable only through the AI executor. The organisation comes from the session and the recorded person from the
// acting-person guard; neither is ever read from the body. Role floor: member.
import { NextRequest, NextResponse } from "next/server"
import { requireAuthOrApiKey, requireRoleOrScope, requireActingPerson } from "@/lib/supabase/auth-guard"
import { setProgressEntryDrawing, ServiceError } from "@/lib/services/construction-exception-capture-service"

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
    const result = await setProgressEntryDrawing({ orgId: ctx.orgId, userId: acting.person.id }, body)
    return NextResponse.json(result, { status: 201 })
  } catch (error) {
    if (error instanceof ServiceError) return NextResponse.json({ error: error.message }, { status: error.status })
    console.error("v1 projexa exceptions progress-drawing error:", error)
    return NextResponse.json({ error: "Failed to record the drawing" }, { status: 500 })
  }
}
