/// <reference types="bun-types" />
// Project: CMPL | Change CHG-CMPL-20261228-001 | 28 Dec 2026
// Purpose: only the owner may name people on the first visit, and the owner's own first visit still works.
// The database is a stand-in that records every write.
import { describe, expect, mock, test } from "bun:test"

let actorLevel = "owner"
let writes: Record<string, unknown>[] = []
let membershipLookups = 0

await mock.module("drizzle-orm", () => ({ and: () => 0, desc: () => 0, eq: () => 0, inArray: () => 0 }))
await mock.module("@/lib/db", () => ({
  dpdpObligation: {}, dpdpObligationTemplate: {}, dpdpIdentity: {}, dpdpIdentityEmail: {}, dpdpStaffGroup: {}, dpdpStaffGroupMember: {},
  dpdpObligationGroupAnswer: {}, dpdpOrganisation: {}, dpdpEvent: {}, dpdpMembership: {},
}))
await mock.module("@/lib/db/tenant-scoped", () => ({
  withDpdpContext: async (_ctx: unknown, fn: (tx: unknown) => unknown) =>
    fn({
      query: {
        // The first membership read is the person doing the naming; later ones are for the person being named.
        dpdpMembership: { findFirst: async () => (membershipLookups++ === 0 ? { level: actorLevel } : { id: "m2" }) },
        dpdpObligation: { findMany: async () => [{ id: "o1", templateId: "t1", progressTotal: 1 }] },
        dpdpObligationTemplate: { findMany: async () => [{ id: "t1", roleTag: "Customer data", appliesWhen: null }] },
        dpdpIdentityEmail: { findFirst: async () => ({ identityId: "i2" }) },
      },
      update: () => ({ set: (values: Record<string, unknown>) => ({ where: async () => { writes.push(values) } }) }),
    }),
}))
await mock.module("@/lib/dpdp-onepage/view-model", () => ({ GRIEVANCE_OFFICER_ROLE_TAG: "officer" }))
await mock.module("./compliance-service", () => ({
  ServiceError: class extends Error { constructor(message: string, public status = 400) { super(message) } },
}))
await mock.module("./dpdp-event-service", () => ({ logDpdpEvent: async () => {} }))

const { completeOwnerFirstVisit } = await import("./dpdp-onepage-service")
const run = () => {
  writes = []; membershipLookups = 0
  return completeOwnerFirstVisit("org", "identity", "Owner", "m1", [{ area: "Customer data", emails: ["a@example.test"], na: false }])
}

describe("first visit: who may name people", () => {
  test("a staff member is refused and nothing is written", async () => {
    actorLevel = "staff"
    await expect(run()).rejects.toThrow(/Only the boss/)
    expect(writes).toHaveLength(0)
  })

  test("the owner can give the job and the first visit is marked seen", async () => {
    actorLevel = "owner"
    await run()
    expect(writes[0]).toMatchObject({ assignedPersonId: "i2" })
    expect(writes.at(-1)).toHaveProperty("firstVisitSeenAt")
  })
})
