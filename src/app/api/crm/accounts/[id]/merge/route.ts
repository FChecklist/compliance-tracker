import { NextRequest, NextResponse } from "next/server"
import { requireAuth } from "@/lib/supabase/auth-guard"
import { mergeAccounts, ServiceError } from "@/lib/services/crm-accounts-service"

type RouteContext = { params: Promise<{ id: string }> }

// POST /api/crm/accounts/[id]/merge -- [id] is the SURVIVING account,
// body.mergedAccountId is the account being absorbed into it (mirrors this
// codebase's "surviving/losing" convention, see mergeAccounts()'s own
// doc-comment in crm-accounts-service.ts).
export async function POST(request: NextRequest, { params }: RouteContext) {
  const { response, dbUser, orgId } = await requireAuth()
  if (response) return response
  if (!orgId || !dbUser) return NextResponse.json({ error: "No organisation found" }, { status: 400 })

  try {
    const { id } = await params
    const body = await request.json()
    if (!body?.mergedAccountId) return NextResponse.json({ error: "mergedAccountId is required" }, { status: 400 })
    const result = await mergeAccounts({ orgId, userId: dbUser.id }, id, body.mergedAccountId)
    return NextResponse.json(result)
  } catch (error) {
    if (error instanceof ServiceError) return NextResponse.json({ error: error.message }, { status: error.status })
    console.error("CRM account merge error:", error)
    return NextResponse.json({ error: "Failed to merge accounts" }, { status: 500 })
  }
}
