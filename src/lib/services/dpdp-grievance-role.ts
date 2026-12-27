// Project: CMPL | Change CHG-CMPL-20261228-001 | 28 Dec 2026
// Purpose: who may answer on behalf of the organisation as Grievance Officer. See ai-os/DPDP_AI_LINK_PARITY.md (role "go").
import { and, eq, inArray, ne } from "drizzle-orm"
import { dpdpObligation, dpdpObligationTemplate } from "@/lib/db"
import { withDpdpContext } from "@/lib/db/tenant-scoped"
import { GRIEVANCE_OFFICER_ROLE_TAG } from "@/lib/dpdp-onepage/view-model"

/**
 * True when this person has been given a Grievance Officer job in this organisation. This is the same question the
 * app's screens and database functions ask to decide that someone is the Grievance Officer; only the owner can give jobs.
 */
export async function holdsGrievanceOfficerRole(orgId: string, identityId: string): Promise<boolean> {
  return withDpdpContext({ orgId }, async (tx) => {
    const jobs = await tx.query.dpdpObligation.findMany({
      where: and(eq(dpdpObligation.orgId, orgId), eq(dpdpObligation.assignedPersonId, identityId), ne(dpdpObligation.state, "not_applicable")),
      columns: { templateId: true },
    })
    if (!jobs.length) return false
    const officerJob = await tx.query.dpdpObligationTemplate.findFirst({
      where: and(inArray(dpdpObligationTemplate.id, jobs.map((j) => j.templateId)), eq(dpdpObligationTemplate.roleTag, GRIEVANCE_OFFICER_ROLE_TAG)),
      columns: { id: true },
    })
    return !!officerJob
  })
}
