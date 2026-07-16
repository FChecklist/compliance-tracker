import { NextRequest, NextResponse } from "next/server"
import { requireAuth } from "@/lib/supabase/auth-guard"
import { listAccountStageHistory, ServiceError } from "@/lib/services/crm-accounts-service"

type RouteContext = { params: Promise<{ id: string }> }

export async function GET(_request: NextRequest, { params }: RouteContext) {
  const { response, orgId } = await requireAuth()
  if (response) return response
  if (!orgId) return NextResponse.json({ history: [] })

  try {
    const { id } = await params
    const history = await listAccountStageHistory({ orgId }, id)
    return NextResponse.json({ history })
  } catch (error) {
    if (error instanceof ServiceError) return NextResponse.json({ error: error.message }, { status: error.status })
    console.error("CRM account stage history error:", error)
    return NextResponse.json({ error: "Failed to fetch account history" }, { status: 500 })
  }
}
