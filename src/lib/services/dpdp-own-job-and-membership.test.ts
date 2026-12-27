/// <reference types="bun-types" />
// Project: CMPL | Change CHG-CMPL-20261228-001 | 28 Dec 2026
// Purpose: a job is closed only by its person or the owner; "welcome seen" and "not me" only change your own membership.
// The database is a stand-in that records writes and the conditions used to pick rows.
import { beforeEach, describe, expect, mock, test } from "bun:test"

let member: { level: string } | undefined
let assignedPersonId: string | null = "me"
let writes = 0
let events = 0
let ownRow = true
let conditions: unknown

const table = (name: string) => new Proxy({}, { get: (_t, column) => `${name}.${String(column)}` })
await mock.module("drizzle-orm", () => ({
  and: (...parts: unknown[]) => parts, eq: (column: unknown, value: unknown) => [column, value],
  desc: () => 0, inArray: () => 0, ne: () => 0, asc: () => 0, isNull: () => 0, sql: () => 0,
}))
await mock.module("@/lib/db", () => ({
  db: {}, dpdpObligation: table("obligation"), dpdpObligationTemplate: table("template"), dpdpIdentity: table("identity"),
  dpdpIdentityEmail: table("email"), dpdpStaffGroup: table("group"), dpdpStaffGroupMember: table("groupMember"),
  dpdpObligationGroupAnswer: table("answer"), dpdpOrganisation: table("org"), dpdpEvent: table("event"), dpdpMembership: table("membership"),
  dpdpObligationLibraryVersion: table("library"), dpdpArtefact: table("artefact"),
}))
await mock.module("@/lib/db/tenant-scoped", () => ({
  withDpdpContext: async (_ctx: unknown, fn: (tx: unknown) => unknown) =>
    fn({
      query: {
        dpdpMembership: { findFirst: async () => member },
        dpdpObligation: { findFirst: async () => ({ id: "o1", assignedPersonId, progressTotal: 1, templateId: "t1" }) },
        dpdpObligationTemplate: { findFirst: async () => ({ name: "a job" }) },
      },
      update: () => ({
        set: () => ({
          where: (where: unknown) => {
            conditions = where
            return { returning: async () => { if (!ownRow) return []; writes++; return [{ id: "x" }] } }
          },
        }),
      }),
    }),
}))
await mock.module("@/lib/dpdp-onepage/view-model", () => ({ GRIEVANCE_OFFICER_ROLE_TAG: "officer" }))
await mock.module("./compliance-service", () => ({
  ServiceError: class extends Error { constructor(message: string, public status = 400) { super(message) } },
}))
await mock.module("./dpdp-event-service", () => ({ logDpdpEvent: async () => { events++ } }))
await mock.module("./dpdp-obligation-library", () => ({ getCurrentLibraryVersion: async () => null, listObligationTemplates: async () => [] }))

const { markObligationDone, submitObligation, markObligationNotMyJob } = await import("./dpdp-obligation-service")
const { acknowledgeRoleWelcome, flagNotMe } = await import("./dpdp-onepage-service")

beforeEach(() => { writes = 0; events = 0; ownRow = true; member = { level: "staff" }; assignedPersonId = "me" })

describe("saying a job is done", () => {
  const done = () => markObligationDone("org", "me", "Staff", "o1")

  test("the job's person may", async () => {
    await done()
    expect(writes).toBe(1)
  })
  test("another staff member may not", async () => {
    assignedPersonId = "someone-else"
    await expect(done()).rejects.toThrow(/Not your job/)
    expect(writes).toBe(0)
  })
  test("nobody but the owner may close an unassigned job", async () => {
    assignedPersonId = null
    await expect(done()).rejects.toThrow(/Not your job/)
  })
  test("the owner may close anyone's job", async () => {
    assignedPersonId = "someone-else"; member = { level: "owner" }
    await done()
    expect(writes).toBe(1)
  })
})

describe.each([
  ["submit", (actor: string) => submitObligation("org", actor, "Staff", "o1", "note")],
  ["not my job", (actor: string) => markObligationNotMyJob("org", actor, "Staff", "o1", "reason")],
] as const)("%s", (_name, act) => {
  test("the job's person may", async () => {
    await act("me")
    expect(writes).toBe(1)
  })
  test("another staff member may not, and nothing changes", async () => {
    assignedPersonId = "someone-else"
    await expect(act("me")).rejects.toThrow(/Not your job/)
    expect(writes).toBe(0)
    expect(events).toBe(0)
  })
  test("a person who is no longer an active member may not", async () => {
    member = undefined
    await expect(act("me")).rejects.toThrow(/Not your job/)
  })
  test("the owner may", async () => {
    assignedPersonId = "someone-else"; member = { level: "owner" }
    await act("me")
    expect(writes).toBe(1)
  })
})

describe.each([["welcome seen", acknowledgeRoleWelcome], ["this isn't me", flagNotMe]] as const)("%s", (_name, action) => {
  test("only the caller's own membership in this organisation is picked", async () => {
    await action("org", "me", "Staff", "m1")
    expect(conditions).toEqual([["membership.id", "m1"], ["membership.orgId", "org"], ["membership.identityId", "me"]])
    expect(events).toBe(1)
  })
  test("someone else's membership id is refused and nothing is logged", async () => {
    ownRow = false
    await expect(action("org", "me", "Staff", "m2")).rejects.toThrow(/not your membership/)
    expect(events).toBe(0)
  })
})
