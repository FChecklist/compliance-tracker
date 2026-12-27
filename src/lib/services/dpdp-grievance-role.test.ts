/// <reference types="bun-types" />
// Project: CMPL | Change CHG-CMPL-20261228-001 | 28 Dec 2026
// Purpose: the Grievance Officer is whoever holds a Grievance Officer job; the database is a stand-in here.
import { describe, expect, mock, test } from "bun:test"

let jobs: { templateId: string }[] = []
let officerTemplate: { id: string } | undefined

await mock.module("@/lib/db", () => ({ dpdpObligation: {}, dpdpObligationTemplate: {} }))
await mock.module("drizzle-orm", () => ({ and: () => 0, eq: () => 0, inArray: () => 0, ne: () => 0 }))
await mock.module("@/lib/dpdp-onepage/view-model", () => ({ GRIEVANCE_OFFICER_ROLE_TAG: "officer" }))
await mock.module("@/lib/db/tenant-scoped", () => ({
  withDpdpContext: async (_ctx: unknown, fn: (tx: unknown) => unknown) =>
    fn({ query: { dpdpObligation: { findMany: async () => jobs }, dpdpObligationTemplate: { findFirst: async () => officerTemplate } } }),
}))

const { holdsGrievanceOfficerRole } = await import("./dpdp-grievance-role")

describe("holdsGrievanceOfficerRole", () => {
  test("no jobs: not the officer", async () => {
    jobs = []; officerTemplate = { id: "t" }
    expect(await holdsGrievanceOfficerRole("o", "i")).toBe(false)
  })
  test("jobs of other kinds only: not the officer", async () => {
    jobs = [{ templateId: "a" }]; officerTemplate = undefined
    expect(await holdsGrievanceOfficerRole("o", "i")).toBe(false)
  })
  test("holds an officer job: the officer", async () => {
    jobs = [{ templateId: "t" }]; officerTemplate = { id: "t" }
    expect(await holdsGrievanceOfficerRole("o", "i")).toBe(true)
  })
})
