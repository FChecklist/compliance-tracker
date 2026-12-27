/// <reference types="bun-types" />
// Project: CMPL | Change CHG-CMPL-20261228-001 | 28 Dec 2026
// Purpose: confirming or throwing away an AI proposal needs the owner.
import { describe, expect, mock, test } from "bun:test"
import { NextRequest, NextResponse } from "next/server"

const session = { orgId: "o", identityId: "i", level: "staff" }
let calls = 0
await mock.module("@/lib/dpdp-internal-ai", () => ({ dpdpInternalAiEnabled: () => true, dpdpInternalAiOffResponse: () => NextResponse.json({}, { status: 503 }) }))
await mock.module("@/lib/services/dpdp-session", () => ({ requireDpdpSession: async () => ({ ctx: session }) }))
await mock.module("@/lib/services/dpdp-organisation-service", () => ({ resolveIdentityLabel: async () => "label" }))
await mock.module("@/lib/services/dpdp-ai-link-service", () => ({ applyAiProposal: async () => { calls++; return {} }, discardAiProposal: async () => { calls++; return {} } }))
await mock.module("@/lib/services/dpdp-route-helpers", () => ({ dpdpErrorResponse: () => NextResponse.json({}, { status: 500 }) }))

describe.each(["apply", "discard"])("ai-work %s", (action) => {
  const post = async () => {
    const route = await import(`./[proposalId]/${action}/route`)
    return route.POST(new NextRequest("http://localhost/api/dpdp", { method: "POST", body: "{}" }), { params: Promise.resolve({ proposalId: "p" }) })
  }
  test("staff are refused and nothing changes", async () => {
    session.level = "staff"; calls = 0
    expect((await post()).status).toBe(403)
    expect(calls).toBe(0)
  })
  test("the owner is allowed", async () => {
    session.level = "owner"; calls = 0
    expect((await post()).status).toBe(200)
    expect(calls).toBe(1)
  })
})
