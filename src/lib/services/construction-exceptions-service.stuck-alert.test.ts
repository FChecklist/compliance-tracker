/// <reference types="bun-types" />
// Phase 2 EXC-ITEM-05: findStuckApprovals was pull-only -- a change order could sit in pending_approval past the cutoff and
// nothing told anyone. It now calls an optional alert hook with the stuck records (and the org/project they belong to) when,
// and only when, there are some, so a caller can raise a notification. The hook's failure never breaks the report.
import { describe, expect, mock, test } from "bun:test"
import * as svc from "./construction-exceptions-service"

const old = new Date(Date.now() - (svc.STUCK_APPROVAL_DAYS + 1) * 86_400_000)
const fakeDb = (rows: unknown[]) => ({ query: { constructionChangeOrders: { findMany: async () => rows } } }) as never

describe("findStuckApprovals alert hook (EXC-ITEM-05)", () => {
  test("calls the alert hook once with the stuck records and their scope", async () => {
    const onStuck = mock(async () => {})
    const out = await svc.findStuckApprovals(fakeDb([{ id: "co1", number: 1, createdAt: old }]), "org-1", "proj-1", onStuck)
    expect(out).toHaveLength(1)
    expect(onStuck).toHaveBeenCalledTimes(1)
    expect(onStuck).toHaveBeenCalledWith(out, { orgId: "org-1", projectId: "proj-1" })
  })

  test("does not call the hook when nothing is stuck", async () => {
    const onStuck = mock(async () => {})
    expect(await svc.findStuckApprovals(fakeDb([]), "org-1", "proj-1", onStuck)).toHaveLength(0)
    expect(onStuck).not.toHaveBeenCalled()
  })

  test("a hook that throws does not lose the records", async () => {
    const onStuck = mock(async () => { throw new Error("mail down") })
    const out = await svc.findStuckApprovals(fakeDb([{ id: "co1", number: 1, createdAt: old }]), "org-1", "proj-1", onStuck)
    expect(out.map((r) => r.id)).toEqual(["co1"])
  })

  test("without a hook the function behaves exactly as before", async () => {
    expect(await svc.findStuckApprovals(fakeDb([{ id: "co1", number: 1, createdAt: old }]), "org-1", "proj-1")).toHaveLength(1)
  })
})
