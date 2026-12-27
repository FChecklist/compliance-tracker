import { describe, expect, test } from "bun:test"
import { isCronAuthorized } from "./cron-auth"

const req = (v?: string) => new Request("http://x/", { headers: v ? { authorization: v } : {} })

describe("isCronAuthorized", () => {
  test("accepts only the exact bearer value", () => {
    expect(isCronAuthorized(req("Bearer abc"), "abc")).toBe(true)
    expect(isCronAuthorized(req("Bearer abd"), "abc")).toBe(false)
    expect(isCronAuthorized(req(), "abc")).toBe(false)
  })
  test("refuses everything with no secret", () => expect(isCronAuthorized(req("Bearer "), "")).toBe(false))
})
