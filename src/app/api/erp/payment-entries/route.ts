import { NextRequest, NextResponse } from "next/server"
import { requireAuth } from "@/lib/supabase/auth-guard"
import { listPaymentEntries, createPaymentEntry, ServiceError } from "@/lib/services/erp-payment-entries-service"

export async function GET(request: NextRequest) {
  const { response, orgId } = await requireAuth()
  if (response) return response
  if (!orgId) return NextResponse.json({ entries: [], total: 0, page: 1, limit: 25, totalPages: 0 })

  try {
    const params = request.nextUrl.searchParams
    const result = await listPaymentEntries(
      { orgId },
      {
        status: params.get("status") || undefined,
        paymentType: params.get("paymentType") || undefined,
        partyType: params.get("partyType") || undefined,
        partyId: params.get("partyId") || undefined,
        fromDate: params.get("fromDate") || undefined,
        toDate: params.get("toDate") || undefined,
        page: params.get("page") ? Number(params.get("page")) : undefined,
        limit: params.get("limit") ? Number(params.get("limit")) : undefined,
      }
    )
    return NextResponse.json(result)
  } catch (error) {
    if (error instanceof ServiceError) return NextResponse.json({ error: error.message }, { status: error.status })
    console.error("Payment entries list error:", error)
    return NextResponse.json({ error: "Failed to fetch payment entries" }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  const { response, dbUser, orgId } = await requireAuth()
  if (response) return response
  if (!orgId || !dbUser) return NextResponse.json({ error: "No organisation found" }, { status: 400 })

  try {
    const body = await request.json()
    const entry = await createPaymentEntry({ orgId, userId: dbUser.id, dbUser }, body)
    return NextResponse.json(entry, { status: 201 })
  } catch (error) {
    if (error instanceof ServiceError) return NextResponse.json({ error: error.message }, { status: error.status })
    console.error("Payment entry create error:", error)
    return NextResponse.json({ error: "Failed to create payment entry" }, { status: 500 })
  }
}
