/// <reference types="bun-types" />
// Project: CMPL | Change CHG-CMPL-20261228-001 | 28 Dec 2026
// Purpose: routes that record something in the organisation's name need the owner, not just a sign-in.
// The session and the services are stand-ins, so no database is used.
import { beforeEach, describe, expect, mock, test } from "bun:test"
import { NextRequest, NextResponse } from "next/server"

const session = { orgId: "org_1", identityId: "identity_1", level: "staff", canSign: false }
let calls = 0
let officer = false
const record = async () => { calls++; return { id: "x" } }

await mock.module("@/lib/services/dpdp-session", () => ({
  requireDpdpSession: async () => ({ ctx: session }),
  requireDpdpSigner: async () => (session.canSign ? { ctx: session } : { response: NextResponse.json({}, { status: 403 }) }),
}))
await mock.module("@/lib/services/dpdp-grievance-role", () => ({ holdsGrievanceOfficerRole: async () => officer }))
await mock.module("@/lib/services/dpdp-governance-service", () => ({ markBoardNotified: record, markIndividualsNotified: record }))
await mock.module("@/lib/services/dpdp-principal-service", () => ({ sendConsentCampaign: record, recordOfficerDecision: record, answerRightsRequest: record }))
await mock.module("@/lib/services/dpdp-obligation-service", () => ({ acceptObligation: record, rejectObligation: record }))
await mock.module("@/lib/services/dpdp-artefact-service", () => ({ acceptArtefact: record }))
await mock.module("@/lib/services/dpdp-organisation-service", () => ({ resolveIdentityLabel: async () => "label" }))
await mock.module("@/lib/services/dpdp-relationship-service", () => ({ signRelationshipAgreement: record }))
await mock.module("@/lib/services/dpdp-route-helpers", () => ({
  dpdpErrorResponse: () => NextResponse.json({}, { status: 500 }),
}))

const routes = [
  "breach/[breachId]/board-notified",
  "breach/[breachId]/individuals-notified",
  "consent-campaigns",
  "obligations/[obligationId]/accept",
  "obligations/[obligationId]/reject",
  "artefacts/[artefactId]/accept",
  "relationships/[relationshipId]/sign",
]
const params = Promise.resolve({ breachId: "b", grievanceId: "g", requestId: "r", obligationId: "o", artefactId: "a", relationshipId: "l" })

describe.each(routes)("%s", (path) => {
  beforeEach(() => { calls = 0 })
  const post = async () => {
    const route = await import(`./${path}/route`)
    return route.POST(new NextRequest("http://localhost/api/dpdp", { method: "POST", body: "{}" }), { params })
  }

  test("a staff member is refused and nothing is written", async () => {
    Object.assign(session, { level: "staff", canSign: false })
    expect((await post()).status).toBe(403)
    expect(calls).toBe(0)
  })

  test("the owner is allowed", async () => {
    Object.assign(session, { level: "owner", canSign: true })
    expect((await post()).status).toBeLessThan(300)
    expect(calls).toBe(1)
  })
})

describe.each(["grievances/[grievanceId]/officer-decision", "rights-requests/[requestId]/answer"])("%s", (path) => {
  beforeEach(() => { calls = 0; officer = false })
  const post = async () => {
    const route = await import(`./${path}/route`)
    return route.POST(new NextRequest("http://localhost/api/dpdp", { method: "POST", body: "{}" }), { params })
  }

  test("a staff member without the Grievance Officer role is refused and nothing is written", async () => {
    Object.assign(session, { level: "staff" })
    expect((await post()).status).toBe(403)
    expect(calls).toBe(0)
  })

  test("a staff member who is the Grievance Officer is allowed", async () => {
    Object.assign(session, { level: "staff" })
    officer = true
    expect((await post()).status).toBeLessThan(300)
    expect(calls).toBe(1)
  })

  test("the owner is allowed", async () => {
    Object.assign(session, { level: "owner" })
    expect((await post()).status).toBeLessThan(300)
    expect(calls).toBe(1)
  })
})
