import { NextRequest, NextResponse } from "next/server"
import { requireAuth } from "@/lib/supabase/auth-guard"
import { listAccounts, listAccountsPaged, createAccount, ServiceError } from "@/lib/services/crm-accounts-service"

export async function GET(request: NextRequest) {
  const { response, orgId } = await requireAuth()
  if (response) return response
  if (!orgId) return NextResponse.json({ accounts: [] })

  try {
    const url = new URL(request.url)
    // Same convention as /api/crm/leads (bare list) -- opting into the
    // paginated/filtered variant only when a caller passes any query param,
    // so existing consumers of a flat `{ accounts: [] }` response keep their
    // exact prior behavior.
    const hasQuery = [...url.searchParams.keys()].length > 0
    if (!hasQuery) {
      const accounts = await listAccounts({ orgId })
      return NextResponse.json({ accounts })
    }

    const page = url.searchParams.get("page") ? Number(url.searchParams.get("page")) : undefined
    const pageSize = url.searchParams.get("pageSize") ? Number(url.searchParams.get("pageSize")) : undefined
    const result = await listAccountsPaged({ orgId }, {
      search: url.searchParams.get("search") ?? undefined,
      status: url.searchParams.get("status") ?? undefined,
      ownerId: url.searchParams.get("ownerId") ?? undefined,
      industry: url.searchParams.get("industry") ?? undefined,
      companyId: url.searchParams.get("companyId") ?? undefined,
      page, pageSize,
    })
    return NextResponse.json({ accounts: result.items, total: result.total, page: result.page, pageSize: result.pageSize })
  } catch (error) {
    if (error instanceof ServiceError) return NextResponse.json({ error: error.message }, { status: error.status })
    console.error("CRM accounts list error:", error)
    return NextResponse.json({ error: "Failed to fetch accounts" }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  const { response, dbUser, orgId } = await requireAuth()
  if (response) return response
  if (!orgId || !dbUser) return NextResponse.json({ error: "No organisation found" }, { status: 400 })

  try {
    const body = await request.json()
    const account = await createAccount({ orgId, userId: dbUser.id }, body)
    return NextResponse.json(account, { status: 201 })
  } catch (error) {
    if (error instanceof ServiceError) return NextResponse.json({ error: error.message }, { status: error.status })
    console.error("CRM account create error:", error)
    return NextResponse.json({ error: "Failed to create account" }, { status: 500 })
  }
}
