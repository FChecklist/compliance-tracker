/// <reference types="bun-types" />
// Project: CMPL | Change CHG-CMPL-20261228-001 | 28 Dec 2026
// Purpose: nobody can invite a person with a role higher than their own.
import { describe, expect, mock, test } from "bun:test"

let role = "manager"
let linksMade = 0
let reachedLookup = 0

await mock.module("@/lib/supabase/auth-guard", () => ({
  requireAuth: async () => ({ response: null, dbUser: { id: "u1", role }, orgId: "org-1" }),
  requireRole: () => null,
}))
await mock.module("@/lib/org-license-service", () => ({ canAssignSeat: async () => ({ allowed: true }) }))
await mock.module("@/lib/db/preauth-lookups", () => ({ lookupUserByEmail: async () => { reachedLookup++; return { orgId: "other" } } }))
await mock.module("@/lib/invite-link-service", () => ({
  INVITE_ROLES: ["admin", "manager", "member", "viewer"],
  isInviteRole: (r: string) => ["admin", "manager", "member", "viewer"].includes(r),
  listInviteLinks: async () => [],
  createInviteLink: async (p: { role: string }) => { linksMade++; return { id: "l", role: p.role, token: "t", expiresAt: new Date(), maxUses: null } },
}))

const users = await import("./route")
const links = await import("../invite-links/route")
const { NextRequest } = await import("next/server")

const post = (handler: (r: any) => Promise<Response>, body: unknown) =>
  handler(new NextRequest("http://localhost/api/x", { method: "POST", body: JSON.stringify(body) }))

describe("role ceiling on invitations", () => {
  test("a manager cannot create an admin", async () => {
    role = "manager"
    const response = await post(users.POST, { name: "N", email: "n@example.test", role: "admin" })
    expect(response.status).toBe(403)
    expect(reachedLookup).toBe(0)
  })

  test("a manager cannot create an admin invite link", async () => {
    role = "manager"
    expect((await post(links.POST, { role: "admin" })).status).toBe(403)
    expect(linksMade).toBe(0)
  })

  test("a manager can still invite a manager, and an admin an admin", async () => {
    role = "manager"
    expect((await post(links.POST, { role: "manager" })).status).toBe(201)
    role = "admin"
    expect((await post(links.POST, { role: "admin" })).status).toBe(201)
    expect((await post(users.POST, { name: "N", email: "n@example.test", role: "admin" })).status).toBe(409)
  })
})
