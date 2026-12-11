/// <reference types="bun-types" />
// R-22 (partial) / R-23 (pass-through): the legacy session route the Scope UI
// calls must carry the structured scope-reduction `conflicts` on its 409, the
// same as the v1 route does. Only the DB-facing service is faked; the route
// handler itself runs for real.
import { describe, test, expect, mock } from "bun:test"

class FakeServiceError extends Error {
  status: number
  constructor(message: string, status: number) {
    super(message)
    this.status = status
  }
}
class FakeScopeReductionError extends FakeServiceError {
  constructor(message: string, public readonly conflicts: unknown[]) {
    super(message, 409)
  }
}

const conflicts = [{ itemCode: "A1", description: "Blockwork", recordedQty: 40, unit: "m2", lastRecordedAt: "2026-12-01" }]

function makeRequest(): Request {
  return new Request("http://localhost/api/construction/boq/b1/revisions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ lineItems: [] }),
  })
}

async function post(thrown: Error) {
  mock.module("@/lib/supabase/auth-guard", () => ({
    requireAuth: mock(async () => ({ response: null, dbUser: { id: "u1", role: "manager", orgId: "org-1" }, orgId: "org-1" })),
    requireRole: () => null,
  }))
  mock.module("@/lib/services/construction-boq-service", () => ({
    createBoqRevision: mock(async () => { throw thrown }),
    ServiceError: FakeServiceError,
    ScopeReductionError: FakeScopeReductionError,
  }))
  const { POST } = await import("./route")
  return POST(makeRequest(), { params: Promise.resolve({ id: "b1" }) })
}

describe("POST /api/construction/boq/[id]/revisions error mapping", () => {
  test("R-22: a scope-reduction 409 carries the structured conflicts", async () => {
    const res = await post(new FakeScopeReductionError("would remove completed work", conflicts))
    expect(res.status).toBe(409)
    const body = await res.json()
    expect(body.error).toBe("would remove completed work")
    expect(body.conflicts).toEqual(conflicts)
  })

  test("a plain ServiceError still maps to its status with no conflicts key", async () => {
    const res = await post(new FakeServiceError("nope", 400))
    expect(res.status).toBe(400)
    const body = await res.json()
    expect(body.error).toBe("nope")
    expect(body.conflicts).toBeUndefined()
  })
})
