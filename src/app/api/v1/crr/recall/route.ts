// Phase 2 R-C16: the read-only REST door onto recall() (src/lib/crr/recall.ts), which had no caller outside its tests.
// The organisation is ALWAYS the caller's own (from the session or API key); no query parameter can change it. Defaults
// to is_current=true chunks; ?asOf=<ISO date> or ?includeSuperseded=true reach the revision chain (recall()'s own rule).
import { NextRequest, NextResponse } from "next/server"
import { requireAuthOrApiKey, requireRoleOrScope } from "@/lib/supabase/auth-guard"
import { recall } from "@/lib/crr/recall"

export async function GET(request: NextRequest) {
  const ctx = await requireAuthOrApiKey(request)
  if (ctx.response) return ctx.response
  const roleErr = requireRoleOrScope(ctx, "member", "read")
  if (roleErr) return roleErr
  if (!ctx.orgId) return NextResponse.json({ error: "No organisation on this account" }, { status: 400 })

  const params = request.nextUrl.searchParams
  const asOfRaw = params.get("asOf")
  let asOf: Date | undefined
  if (asOfRaw) {
    asOf = new Date(asOfRaw)
    if (Number.isNaN(asOf.getTime())) return NextResponse.json({ error: "asOf must be a valid date" }, { status: 400 })
  }
  const limitRaw = params.get("limit")
  const limit = limitRaw ? Number(limitRaw) : undefined
  if (limit !== undefined && (!Number.isInteger(limit) || limit <= 0)) return NextResponse.json({ error: "limit must be a positive whole number" }, { status: 400 })

  try {
    const chunks = await recall({
      orgId: ctx.orgId,
      docUid: params.get("docUid") || undefined,
      asOf,
      includeSuperseded: params.get("includeSuperseded") === "true" ? true : undefined,
      limit,
    })
    return NextResponse.json({ chunks })
  } catch (error) {
    console.error("v1 crr recall error:", error)
    return NextResponse.json({ error: "Failed to recall documents" }, { status: 500 })
  }
}
