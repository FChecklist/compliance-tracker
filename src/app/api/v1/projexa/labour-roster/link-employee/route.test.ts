/// <reference types="bun-types" />
// Phase 2 EXC-ITEM-21: linkRosterEmployee (construction-exception-capture-service.ts) was AI-only. POST
// /api/v1/projexa/labour-roster/link-employee is its REST door: org from the session, recorded person from the
// acting-person guard, role floor member.
import { describe, test, expect, mock } from "bun:test"

class ServiceError extends Error {
  status: number
  constructor(message: string, status: number) {
    super(message)
    this.status = status
  }
}
function mockAuth(roleErr: Response | null = null) {
  mock.module("@/lib/supabase/auth-guard", () => ({
    requireAuthOrApiKey: mock(async () => ({ orgId: "org-1", dbUser: { id: "user-1" }, apiKey: null, response: null })),
    requireRoleOrScope: mock(() => roleErr),
    requireActingPerson: mock(async () => ({ acting: { person: { id: "user-1" } }, error: null })),
  }))
}
const post = (body: unknown) => ({ json: async () => body, headers: new Headers() }) as any
const BODY = { projectId: "p1", rosterId: "r1", employeeId: "e1" }

describe("POST /api/v1/projexa/labour-roster/link-employee (EXC-ITEM-21)", () => {
  test("wraps linkRosterEmployee with the session org and the acting person", async () => {
    mockAuth()
    const linkRosterEmployee = mock(async () => ({ id: "r1", employeeId: "e1" }))
    mock.module("@/lib/services/construction-exception-capture-service", () => ({ linkRosterEmployee, ServiceError }))
    const { POST } = await import("./route")
    const res = await POST(post({ ...BODY, orgId: "org-evil" }))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ id: "r1", employeeId: "e1" })
    const [ctx, input] = linkRosterEmployee.mock.calls[0] as unknown as [unknown, Record<string, unknown>]
    expect(ctx).toEqual({ orgId: "org-1", userId: "user-1" })
    expect(input).toMatchObject(BODY)
  })

  test("a ServiceError keeps its status (409 already linked); a role below member never reaches the service", async () => {
    mockAuth()
    const linkRosterEmployee = mock(async () => { throw new ServiceError("This roster entry is already linked to another employee", 409) })
    mock.module("@/lib/services/construction-exception-capture-service", () => ({ linkRosterEmployee, ServiceError }))
    const { POST } = await import("./route")
    expect((await POST(post(BODY))).status).toBe(409)

    mockAuth(new Response(JSON.stringify({ error: "requires role" }), { status: 403 }))
    const untouched = mock(async () => ({}))
    mock.module("@/lib/services/construction-exception-capture-service", () => ({ linkRosterEmployee: untouched, ServiceError }))
    const { POST: POST2 } = await import("./route")
    expect((await POST2(post(BODY))).status).toBe(403)
    expect(untouched).not.toHaveBeenCalled()
  })
})
