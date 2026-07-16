import { NextRequest, NextResponse } from "next/server"
import { requireAuth } from "@/lib/supabase/auth-guard"
import { bulkReassignAccounts, ServiceError } from "@/lib/services/crm-accounts-service"

// POST /api/crm/accounts/reassign { accountIds: string[], ownerId: string | null }
// -- same bulk-reassignment shape as crm-service.ts's bulkReassignLeads/
// bulkReassignOpportunities, for redistributing a departed/on-leave rep's
// account book across hundreds of rows at once.
export async function POST(request: NextRequest) {
  const { response, dbUser, orgId } = await requireAuth()
  if (response) return response
  if (!orgId || !dbUser) return NextResponse.json({ error: "No organisation found" }, { status: 400 })

  try {
    const body = await request.json()
    const accounts = await bulkReassignAccounts({ orgId, userId: dbUser.id }, body?.accountIds ?? [], body?.ownerId ?? null)
    return NextResponse.json({ accounts })
  } catch (error) {
    if (error instanceof ServiceError) return NextResponse.json({ error: error.message }, { status: error.status })
    console.error("CRM account bulk reassign error:", error)
    return NextResponse.json({ error: "Failed to reassign accounts" }, { status: 500 })
  }
}
