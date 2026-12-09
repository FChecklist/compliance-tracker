/// <reference types="bun-types" />
// Phase 2 group 6: REST doors onto construction-exception-capture-service.ts. Before this, setProgressEntryDrawing
// (EXC-ITEM-03), recordVendorDispute (EXC-ITEM-10), recordCustomerComplaint (EXC-ITEM-11/12) and recordCustomerApproval
// (EXC-ITEM-15/16) were reachable only through the AI executor; the report could detect the gap and no person could close
// it from the app. Each route authenticates, applies a role floor, resolves the acting person (the person recorded on the
// audit row), and passes the organisation from the session -- never from the body.
import { describe, test, expect, mock } from "bun:test"

class ServiceError extends Error {
  status: number
  constructor(message: string, status: number) {
    super(message)
    this.status = status
  }
}

function mockAuth(opts: { orgId?: string | null; response?: Response | null; roleErr?: Response | null } = {}) {
  const orgId = opts.orgId === undefined ? "org-1" : opts.orgId
  const requireRoleOrScope = mock(() => opts.roleErr ?? null)
  mock.module("@/lib/supabase/auth-guard", () => ({
    requireAuthOrApiKey: mock(async () => ({ orgId, dbUser: orgId ? { id: "user-1" } : null, apiKey: null, response: opts.response ?? null })),
    requireRoleOrScope,
    requireOrg: mock((c: { orgId: string | null }) => (c.orgId ? null : new Response(JSON.stringify({ error: "No organisation on this account" }), { status: 400 }))),
    requireActingPerson: mock(async () => ({ acting: { person: { id: "user-1" } }, error: null })),
  }))
  return { requireRoleOrScope }
}
const svcModule = (fn: unknown) => ({ setProgressEntryDrawing: fn, recordVendorDispute: fn, recordCustomerComplaint: fn, recordCustomerApproval: fn, ServiceError })
const post = (body: unknown) => ({ json: async () => body, headers: new Headers(), nextUrl: new URL("http://localhost/x") }) as any

const ROUTES = [
  { item: "EXC-ITEM-03", dir: "progress-drawing", fn: "setProgressEntryDrawing", body: { projectId: "p1", progressEntryId: "e1", drawingDocumentId: "d1" } },
  { item: "EXC-ITEM-10", dir: "vendor-dispute", fn: "recordVendorDispute", body: { projectId: "p1", description: "Rebar short", amountDisputed: 5 } },
  { item: "EXC-ITEM-11", dir: "customer-complaint", fn: "recordCustomerComplaint", body: { projectId: "p1", description: "Tiles re-laid", category: "work_dispute" } },
  { item: "EXC-ITEM-12", dir: "customer-complaint", fn: "recordCustomerComplaint", body: { projectId: "p1", description: "Site noise" } },
  { item: "EXC-ITEM-15", dir: "customer-approval", fn: "recordCustomerApproval", body: { projectId: "p1", boqId: "b1", evidenceDocumentId: "d9" } },
  { item: "EXC-ITEM-16", dir: "customer-approval", fn: "recordCustomerApproval", body: { projectId: "p1", boqId: "b2", evidenceDocumentId: "d9" } },
] as const

for (const r of ROUTES) {
  describe(`POST /api/v1/projexa/exceptions/${r.dir} (${r.item})`, () => {
    test("wraps the service: org from the session, acting person from the guard, 201 with the result", async () => {
      mockAuth()
      const service = mock(async () => ({ id: "rec-1" }))
      mock.module("@/lib/services/construction-exception-capture-service", () => (svcModule(service)))
      const { POST } = await import(`./${r.dir}/route`)
      const res = await POST(post({ ...r.body, orgId: "org-evil" }))
      expect(res.status).toBe(201)
      expect(await res.json()).toEqual({ id: "rec-1" })
      expect(service).toHaveBeenCalledTimes(1)
      const [ctx, input] = service.mock.calls[0] as unknown as [{ orgId: string; userId: string }, Record<string, unknown>]
      expect(ctx).toEqual({ orgId: "org-1", userId: "user-1" })
      for (const [k, v] of Object.entries(r.body)) expect(input[k]).toBe(v)
    })

    test("a ServiceError keeps its status; a role below the floor never reaches the service", async () => {
      mockAuth()
      const service = mock(async () => { throw new ServiceError("Drawing not found", 404) })
      mock.module("@/lib/services/construction-exception-capture-service", () => (svcModule(service)))
      const { POST } = await import(`./${r.dir}/route`)
      const res = await POST(post(r.body))
      expect(res.status).toBe(404)
      expect(await res.json()).toEqual({ error: "Drawing not found" })

      mockAuth({ roleErr: new Response(JSON.stringify({ error: "requires role" }), { status: 403 }) })
      const untouched = mock(async () => ({}))
      mock.module("@/lib/services/construction-exception-capture-service", () => (svcModule(untouched)))
      const { POST: POST2 } = await import(`./${r.dir}/route`)
      expect((await POST2(post(r.body))).status).toBe(403)
      expect(untouched).not.toHaveBeenCalled()
    })
  })
}
