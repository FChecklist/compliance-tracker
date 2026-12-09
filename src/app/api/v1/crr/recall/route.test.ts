/// <reference types="bun-types" />
// Phase 2 R-C16: recall() (src/lib/crr/recall.ts) had no caller outside its own tests and no route, so the
// retrieval layer was unreachable. GET /api/v1/crr/recall is the minimal read-only route over it, scoped to the
// caller's own org -- the org always comes from the session, never from the query string.
import { describe, test, expect, mock } from "bun:test"

function mockAuth(ctx: { orgId: string | null; response?: Response | null; roleErr?: Response | null }) {
  mock.module("@/lib/supabase/auth-guard", () => ({
    requireAuthOrApiKey: mock(async () => ({ orgId: ctx.orgId, dbUser: ctx.orgId ? { id: "user-1" } : null, apiKey: null, response: ctx.response ?? null })),
    requireRoleOrScope: mock(() => ctx.roleErr ?? null),
    requireOrg: mock((c: { orgId: string | null }) => (c.orgId ? null : new Response(JSON.stringify({ error: "No organisation on this account" }), { status: 400 }))),
  }))
}
const req = (qs = "") => ({ nextUrl: new URL(`http://localhost/api/v1/crr/recall${qs}`) }) as any

describe("GET /api/v1/crr/recall (R-C16)", () => {
  test("calls recall() for the caller's org and returns its chunks", async () => {
    mockAuth({ orgId: "org-1" })
    const chunks = [{ chunkId: "c1", sourceObjectId: "s1", docUid: "d1", isCurrent: true, seq: 0, content: "hello" }]
    const recall = mock(async () => chunks)
    mock.module("@/lib/crr/recall", () => ({ recall }))
    const { GET } = await import("./route")
    const res = await GET(req("?docUid=d1&limit=5"))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ chunks })
    expect(recall).toHaveBeenCalledWith(expect.objectContaining({ orgId: "org-1", docUid: "d1", limit: 5 }))
  })

  test("an orgId in the query string can never widen the scope", async () => {
    mockAuth({ orgId: "org-1" })
    const recall = mock(async () => [])
    mock.module("@/lib/crr/recall", () => ({ recall }))
    const { GET } = await import("./route")
    await GET(req("?orgId=org-2"))
    expect((recall.mock.calls[0] as any)[0].orgId).toBe("org-1")
  })

  test("asOf and includeSuperseded reach the historical chain; a bad asOf is a 400", async () => {
    mockAuth({ orgId: "org-1" })
    const recall = mock(async () => [])
    mock.module("@/lib/crr/recall", () => ({ recall }))
    const { GET } = await import("./route")
    expect((await GET(req("?includeSuperseded=true"))).status).toBe(200)
    expect((recall.mock.calls[0] as any)[0].includeSuperseded).toBe(true)
    expect((await GET(req("?asOf=2026-01-01T00:00:00Z"))).status).toBe(200)
    expect((recall.mock.calls[1] as any)[0].asOf).toEqual(new Date("2026-01-01T00:00:00Z"))
    const bad = await GET(req("?asOf=not-a-date"))
    expect(bad.status).toBe(400)
    expect(recall).toHaveBeenCalledTimes(2)
  })

  test("an unauthenticated caller is refused before recall() runs", async () => {
    mockAuth({ orgId: null, response: new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401 }) })
    const recall = mock(async () => [])
    mock.module("@/lib/crr/recall", () => ({ recall }))
    const { GET } = await import("./route")
    expect((await GET(req())).status).toBe(401)
    expect(recall).not.toHaveBeenCalled()
  })
})
