/// <reference types="bun-types" />
// Project: CMPL (DPDP screens). Date: 2026-12-27.
// Purpose: organisation checks for two save routes.
// The session and the two services are replaced with stand-ins, so no database is used.
import { beforeEach, describe, expect, mock, test } from "bun:test"
import { NextRequest, NextResponse } from "next/server"

const session = { orgId: "org_session", identityId: "identity_session", level: "owner" }
let saved: Record<string, unknown>[] = []
const record = async (input: Record<string, unknown>) => { saved.push(input); return { id: "new" } }

await mock.module("@/lib/services/dpdp-session", () => ({ requireDpdpSession: async () => ({ ctx: session }) }))
await mock.module("@/lib/services/dpdp-governance-service", () => ({ appointGrievanceOfficer: record, getCurrentGrievanceOfficer: async () => null }))
await mock.module("@/lib/services/dpdp-data-map-service", () => ({ addDataCategory: record, listDataMap: async () => [] }))
await mock.module("@/lib/services/dpdp-route-helpers", () => ({ dpdpErrorResponse: () => NextResponse.json({ error: "failed" }, { status: 500 }) }))

const officer = await import("./grievance-officer/route")
const dataMap = await import("./data-map/route")

const extra = { orgId: "org_other", actorIdentityId: "identity_other", id: "chosen_id" }
const post = (handler: (r: NextRequest) => Promise<Response>, body: unknown) =>
  handler(new NextRequest("http://localhost/api/dpdp", { method: "POST", body: JSON.stringify(body) }))

describe.each([
  ["grievance-officer", officer.POST, { personName: "A Person", email: "a@example.test", appointmentMode: "office_order" }],
  ["data-map", dataMap.POST, { category: "Payroll", holderKind: "internal_person" }],
] as const)("%s: organisation checks", (_name, handler, fields) => {
  beforeEach(() => { saved = [] })

  test("saves the expected fields for the signed-in organisation", async () => {
    const response = await post(handler, { ...fields, ...extra })
    expect(response.status).toBe(201)
    expect(saved).toHaveLength(1)
    expect(saved[0]).toMatchObject({ ...fields, orgId: session.orgId, actorIdentityId: session.identityId })
    expect(saved[0]).not.toHaveProperty("id")
  })
})
