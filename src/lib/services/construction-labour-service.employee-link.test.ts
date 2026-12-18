/// <reference types="bun-types" />
// Phase 2 EXC-ITEM-21: RosterInput had no employee field, so a roster row could only be tied to an employee profile through
// the AI-only linkRosterEmployee. createRosterEntry now takes an optional employeeId (the employee_profiles.id payroll uses),
// checked against the organisation, and stored on the new row; an employee of another organisation is "not found".
import { describe, expect, mock, test } from "bun:test"

let inserted: Record<string, unknown>[] = []
let employees: { id: string; orgId: string }[] = []
const db = {
  query: {
    projects: { findFirst: async () => ({ id: "p1", orgId: "org-1" }) },
    employeeProfiles: { findFirst: async () => employees[0] ?? undefined },
  },
  execute: async () => [{ last_number: 7 }],
  insert: () => ({
    values: (v: Record<string, unknown>) => ({
      returning: async () => {
        const row = { ...v, id: "roster-1" }
        inserted.push(row)
        return [row]
      },
    }),
  }),
}
mock.module("@/lib/db/tenant-scoped", () => ({ withTenantContext: async (_c: unknown, fn: (d: unknown) => Promise<unknown>) => fn(db) }))
const { createRosterEntry, ServiceError } = await import("./construction-labour-service")

describe("createRosterEntry: optional employeeId (EXC-ITEM-21)", () => {
  test("an employeeId of this organisation is stored on the new roster row", async () => {
    inserted = []
    employees = [{ id: "emp-1", orgId: "org-1" }]
    const row = await createRosterEntry({ orgId: "org-1" }, { projectId: "p1", name: "Mason A", dailyRate: 100, employeeId: "emp-1" } as never)
    expect(inserted).toHaveLength(1)
    expect(inserted[0].employeeId).toBe("emp-1")
    expect((row as { employeeId?: string }).employeeId).toBe("emp-1")
  })

  test("an employeeId that is not an employee of this organisation is refused 404 and nothing is written", async () => {
    inserted = []
    employees = []
    let err: unknown = null
    try {
      await createRosterEntry({ orgId: "org-1" }, { projectId: "p1", name: "Mason A", dailyRate: 100, employeeId: "emp-other-org" } as never)
    } catch (e) {
      err = e
    }
    expect(err).toBeInstanceOf(ServiceError)
    expect((err as InstanceType<typeof ServiceError>).status).toBe(404)
    expect(inserted).toHaveLength(0)
  })

  test("without an employeeId the row is created exactly as before, employeeId null", async () => {
    inserted = []
    employees = []
    await createRosterEntry({ orgId: "org-1" }, { projectId: "p1", name: "Helper B", dailyRate: 80 })
    expect(inserted[0].employeeId ?? null).toBeNull()
  })
})
