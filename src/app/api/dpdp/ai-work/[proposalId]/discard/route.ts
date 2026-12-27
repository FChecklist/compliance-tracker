import { NextResponse } from "next/server"
import { requireDpdpSession } from "@/lib/services/dpdp-session"
import { dpdpErrorResponse } from "@/lib/services/dpdp-route-helpers"
import { resolveIdentityLabel } from "@/lib/services/dpdp-organisation-service"
import { discardAiProposal } from "@/lib/services/dpdp-ai-link-service"
import { dpdpInternalAiEnabled, dpdpInternalAiOffResponse } from "@/lib/dpdp-internal-ai"

export async function POST(_request: Request, { params }: { params: Promise<{ proposalId: string }> }) {
  if (!dpdpInternalAiEnabled()) return dpdpInternalAiOffResponse()
  const result = await requireDpdpSession()
  if ("response" in result) return result.response
  // An AI proposal can give jobs to people; only the owner confirms or throws one away.
  if (result.ctx.level !== "owner") return NextResponse.json({ error: "Only the boss can do this" }, { status: 403 })
  try {
    const { proposalId } = await params
    const label = await resolveIdentityLabel(result.ctx.identityId)
    const proposal = await discardAiProposal(result.ctx.orgId, result.ctx.identityId, label, proposalId)
    return NextResponse.json(proposal)
  } catch (error) {
    return dpdpErrorResponse(error, "Could not discard that proposal")
  }
}
