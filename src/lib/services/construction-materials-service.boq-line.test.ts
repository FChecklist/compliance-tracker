/// <reference types="bun-types" />
// Phase 2 EXC-ITEM-18 / EXC-ITEM-27: a material issue (and a material order) with no BOQ line is the "not remembered / no
// BOQ line recorded" failure the exceptions report detects after the fact. The service now refuses it up front with a 400
// ServiceError, before any transaction is opened. A blank or whitespace-only id counts as missing.
import { describe, expect, test, mock } from "bun:test"

const withTenantContext = mock(async () => {
  throw new Error("REACHED_DB: the refusal must come before a transaction is opened")
})
mock.module("@/lib/db/tenant-scoped", () => ({ withTenantContext }))

const { createMaterialIssue, createMaterialOrder, ServiceError } = await import("./construction-materials-service")

const ISSUE = { projectId: "p1", materialId: "m1", issuedDate: "2026-01-05", quantity: 2, createdById: "u1" }
const ORDER = { projectId: "p1", materialId: "m1", quantity: 2, expectedDate: "2026-02-01", createdById: "u1" }

async function refusal(run: () => Promise<unknown>) {
  try {
    await run()
  } catch (e) {
    return e
  }
  return null
}

describe("EXC-ITEM-18 / EXC-ITEM-27: a BOQ line is required", () => {
  for (const [label, value] of [["omitted", undefined], ["null", null], ["blank", "   "]] as const) {
    test(`createMaterialIssue refuses a ${label} boqLineItemId with a 400 ServiceError`, async () => {
      withTenantContext.mockClear()
      const err = await refusal(() => createMaterialIssue({ orgId: "org-1" }, { ...ISSUE, boqLineItemId: value } as never))
      expect(err).toBeInstanceOf(ServiceError)
      expect((err as InstanceType<typeof ServiceError>).status).toBe(400)
      expect((err as Error).message).toContain("boqLineItemId")
      expect(withTenantContext).not.toHaveBeenCalled()
    })

    test(`createMaterialOrder refuses a ${label} boqLineItemId with a 400 ServiceError`, async () => {
      withTenantContext.mockClear()
      const err = await refusal(() => createMaterialOrder({ orgId: "org-1" }, { ...ORDER, boqLineItemId: value } as never))
      expect(err).toBeInstanceOf(ServiceError)
      expect((err as InstanceType<typeof ServiceError>).status).toBe(400)
      expect(withTenantContext).not.toHaveBeenCalled()
    })
  }

  test("a real boqLineItemId passes the check and goes on to the transaction", async () => {
    withTenantContext.mockClear()
    const err = await refusal(() => createMaterialIssue({ orgId: "org-1" }, { ...ISSUE, boqLineItemId: "li-1" }))
    expect((err as Error).message).toStartWith("REACHED_DB")
    const err2 = await refusal(() => createMaterialOrder({ orgId: "org-1" }, { ...ORDER, boqLineItemId: "li-1" }))
    expect((err2 as Error).message).toStartWith("REACHED_DB")
  })
})
