/// <reference types="bun-types" />
// Project: CMPL | Change CHG-CMPL-20261228-001 | 28 Dec 2026
// Purpose: the platform-wide error text is shown to platform staff only.
import { describe, expect, mock, test } from "bun:test"

let role = "admin"
await mock.module("@/lib/supabase/auth-guard", () => ({ requireAuth: async () => ({ response: null, dbUser: { role } }) }))
await mock.module("@/lib/db", () => ({
  applicationErrors: {},
  db: {
    query: { applicationErrors: { findMany: async () => [{ id: "e1", message: "text" }] } },
    select: () => ({ from: () => ({ where: async () => [{ count: 1 }] }) }),
  },
}))
await mock.module("drizzle-orm", () => ({ desc: () => 0, gte: () => 0, sql: () => 0 }))

const { GET } = await import("./route")

describe("system health", () => {
  test("an organisation admin sees counts but no error text", async () => {
    role = "admin"
    const body = await (await GET()).json()
    expect(body.count24h).toBe(1)
    expect(body.recent).toEqual([])
  })
  test("platform staff see the error text", async () => {
    role = "veridian_admin"
    expect((await (await GET()).json()).recent).toHaveLength(1)
  })
  test("a member is refused", async () => {
    role = "member"
    expect((await GET()).status).toBe(403)
  })
})
