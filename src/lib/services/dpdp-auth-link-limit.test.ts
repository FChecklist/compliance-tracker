/// <reference types="bun-types" />
// Project: CMPL | Change CHG-CMPL-20261228-001 | 28 Dec 2026
// Purpose: the public "send me a sign-in link" call is limited per address and per network.
import { describe, expect, mock, test } from "bun:test"

let recent = { ip: 0, address: 0 }
let mails = 0
let lookups = 0

await mock.module("@/lib/db", () => {
  const table = new Proxy({}, { get: (_t, key) => key })
  return {
    dpdpIdentity: table, dpdpIdentityEmail: table, dpdpLoginToken: table, dpdpSession: table, dpdpMembership: table,
    db: {
      query: {
        // The first lookup of a call with a network address counts that network; the next counts the mailbox.
        dpdpLoginToken: { findMany: async () => Array.from({ length: lookups++ === 0 ? recent.ip : recent.address }) },
        dpdpIdentityEmail: { findFirst: async () => ({ identityId: "i1" }) },
      },
      transaction: async () => "i1",
      insert: () => ({ values: async () => {} }),
    },
  }
})
await mock.module("drizzle-orm", () => ({ eq: () => 0, and: () => 0, isNull: () => 0, gt: () => 0, gte: () => 0 }))
await mock.module("@/lib/email", () => ({ sendEmail: async () => { mails++ }, emailTemplate: () => "" }))
await mock.module("./dpdp-event-service", () => ({ logDpdpEvent: async () => {} }))
await mock.module("./compliance-service", () => ({
  ServiceError: class extends Error { constructor(message: string, public status = 400) { super(message) } },
}))

const { requestDpdpMagicLink } = await import("./dpdp-auth-service")
const ask = async (ip: number, address: number) => {
  recent = { ip, address }; lookups = 0; mails = 0
  await requestDpdpMagicLink("a@example.test", { requestIp: "192.0.2.1" })
}

describe("sign-in link limits", () => {
  test("under both limits, one mail is sent", async () => {
    await ask(0, 0)
    expect(mails).toBe(1)
  })
  test("too many for one mailbox: nothing more is sent, and no error is shown", async () => {
    await ask(0, 5)
    expect(mails).toBe(0)
  })
  test("too many from one network is refused", async () => {
    await expect(ask(30, 0)).rejects.toThrow(/Too many requests/)
    expect(mails).toBe(0)
  })
})
