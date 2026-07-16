import { NextRequest, NextResponse } from "next/server"
import { requireAuth } from "@/lib/supabase/auth-guard"
import { findDuplicateAccountCandidates, ServiceError } from "@/lib/services/crm-accounts-service"

// GET /api/crm/accounts/duplicates?name=Acme+Retail&website=acme.com --
// a "did you mean an existing account?" check, meant to be called from the
// New Account dialog before submit (see crm-accounts-service.ts's
// findDuplicateAccountCandidates doc-comment).
export async function GET(request: NextRequest) {
  const { response, orgId } = await requireAuth()
  if (response) return response
  if (!orgId) return NextResponse.json({ candidates: [] })

  try {
    const url = new URL(request.url)
    const name = url.searchParams.get("name") ?? ""
    const website = url.searchParams.get("website") ?? undefined
    if (!name.trim()) return NextResponse.json({ candidates: [] })
    const candidates = await findDuplicateAccountCandidates({ orgId }, name, website)
    return NextResponse.json({ candidates })
  } catch (error) {
    if (error instanceof ServiceError) return NextResponse.json({ error: error.message }, { status: error.status })
    console.error("CRM account duplicates error:", error)
    return NextResponse.json({ error: "Failed to check for duplicate accounts" }, { status: 500 })
  }
}
