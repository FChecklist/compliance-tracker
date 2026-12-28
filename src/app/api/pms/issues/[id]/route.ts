import { NextRequest, NextResponse } from "next/server"
import { requireAuth, requireRole } from "@/lib/supabase/auth-guard"
import { requirePmsEnabled, ServiceError } from "@/lib/services/pms-enablement-service"
import { getIssue, updateIssue } from "@/lib/services/pms-issue-service"
import { maySetTaskCompletion, TASK_COMPLETION_FORBIDDEN_MESSAGE } from "@/lib/supabase/role-rank"

type RouteContext = { params: Promise<{ id: string }> }

export async function GET(_request: NextRequest, { params }: RouteContext) {
  const { response, orgId } = await requireAuth()
  if (response) return response
  if (!orgId) return NextResponse.json({ error: "No organisation found" }, { status: 400 })

  try {
    await requirePmsEnabled(orgId)
    const { id } = await params
    const issue = await getIssue({ orgId }, id)
    return NextResponse.json(issue)
  } catch (error) {
    if (error instanceof ServiceError) return NextResponse.json({ error: error.message }, { status: error.status })
    console.error("PMS issue get error:", error)
    return NextResponse.json({ error: "Failed to fetch issue" }, { status: 500 })
  }
}

export async function PATCH(request: NextRequest, { params }: RouteContext) {
  const { response, dbUser, orgId } = await requireAuth()
  if (response) return response
  if (!orgId || !dbUser) return NextResponse.json({ error: "No organisation found" }, { status: 400 })

  const roleCheck = requireRole(dbUser, "member")
  if (roleCheck) return roleCheck

  try {
    await requirePmsEnabled(orgId)
    const { id } = await params
    const body = await request.json()
    // Only a manager or above may type a task's completion percentage (role-rank.ts).
    if (body?.completionPercentage !== undefined && !maySetTaskCompletion(dbUser.role)) {
      return NextResponse.json({ error: TASK_COMPLETION_FORBIDDEN_MESSAGE }, { status: 403 })
    }
    const result = await updateIssue({ orgId, userId: dbUser.id, dbUser }, id, body)
    return NextResponse.json(result)
  } catch (error) {
    if (error instanceof ServiceError) return NextResponse.json({ error: error.message }, { status: error.status })
    console.error("PMS issue update error:", error)
    return NextResponse.json({ error: "Failed to update issue" }, { status: 500 })
  }
}
