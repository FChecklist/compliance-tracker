import { NextRequest, NextResponse } from "next/server"
import { requireAuth, requireRole } from "@/lib/supabase/auth-guard"
import { requirePmsEnabled, ServiceError } from "@/lib/services/pms-enablement-service"
import { getIssue, updateIssue, type IssuePatch } from "@/lib/services/pms-issue-service"

// The fields this route changes: the ones the board and the issue panel send. Anything else in a request is ignored.
const EDITABLE_FIELDS = ["title", "description", "statusId", "priority", "typeId", "assigneeIds"] as const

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
    const patch = Object.fromEntries(EDITABLE_FIELDS.filter((f) => body?.[f] !== undefined).map((f) => [f, body[f]])) as IssuePatch
    const result = await updateIssue({ orgId, userId: dbUser.id, dbUser }, id, patch)
    return NextResponse.json(result)
  } catch (error) {
    if (error instanceof ServiceError) return NextResponse.json({ error: error.message }, { status: error.status })
    console.error("PMS issue update error:", error)
    return NextResponse.json({ error: "Failed to update issue" }, { status: 500 })
  }
}
