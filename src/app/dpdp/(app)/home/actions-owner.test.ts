/// <reference types="bun-types" />
// Project: CMPL | Change CHG-CMPL-20261228-001 | 28 Dec 2026
// Purpose: the first-visit save action is refused for anyone but the owner.
import { describe, expect, mock, test } from "bun:test"

let level = "staff"
let calls = 0
await mock.module("next/cache", () => ({ revalidatePath: () => {} }))
await mock.module("@/lib/services/dpdp-session", () => ({ getDpdpAuthContext: async () => ({ orgId: "o", identityId: "i", level }) }))
await mock.module("@/lib/services/dpdp-obligation-service", () => ({ answerGroupObligation: async () => {}, markObligationDone: async () => {} }))
await mock.module("@/lib/services/dpdp-onepage-service", () => ({
  completeOwnerFirstVisit: async () => { calls++ }, acknowledgeRoleWelcome: async () => {}, flagNotMe: async () => {},
}))

const { saveFirstVisitAssignments } = await import("./actions")

describe("saveFirstVisitAssignments", () => {
  test("staff are refused", async () => {
    level = "staff"; calls = 0
    await expect(saveFirstVisitAssignments("m", [])).rejects.toThrow(/Only the boss/)
    expect(calls).toBe(0)
  })
  test("the owner's save goes through", async () => {
    level = "owner"; calls = 0
    await saveFirstVisitAssignments("m", [])
    expect(calls).toBe(1)
  })
})
