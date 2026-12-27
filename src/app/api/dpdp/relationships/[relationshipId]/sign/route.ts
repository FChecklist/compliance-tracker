import { NextRequest, NextResponse } from "next/server"
import { requireDpdpSigner } from "@/lib/services/dpdp-session"
import { signRelationshipAgreement } from "@/lib/services/dpdp-relationship-service"
import { dpdpErrorResponse } from "@/lib/services/dpdp-route-helpers"

// Signing binds the organisation, so only someone who may sign can do it.
export async function POST(_request: NextRequest, { params }: { params: Promise<{ relationshipId: string }> }) {
  const result = await requireDpdpSigner()
  if ("response" in result) return result.response
  try {
    const { relationshipId } = await params
    const updated = await signRelationshipAgreement(result.ctx.orgId, result.ctx.identityId, relationshipId)
    return NextResponse.json(updated)
  } catch (error) {
    return dpdpErrorResponse(error, "Could not sign that")
  }
}
