/// <reference types="bun-types" />
// Phase 2 EXC-ITEM-15 / EXC-ITEM-16: findBoqWithoutCustomerApproval looked only at construction_boqs.customer_approved_at.
// A BOQ revision whose change order was e-signed by every signer (the same "signed" state esignature-service.ts's
// changeOrderTransitionAfter() uses: at least one signer and all signed) HAS the customer's approval on record and must
// not be reported as missing it. A partly-signed or unsigned change order does not clear it.
import { describe, expect, test } from "bun:test"
import * as svc from "./construction-exceptions-service"

type Rows = Record<string, unknown>[]
function fakeDb(data: { boqs: Rows; changeOrders?: Rows; signers?: Rows }) {
  const t = (rows: Rows) => ({ findMany: async () => rows, findFirst: async () => rows[0] ?? null })
  return {
    query: {
      constructionBoqs: t(data.boqs),
      constructionChangeOrders: t(data.changeOrders ?? []),
      esignatureSigners: t(data.signers ?? []),
    },
  } as never
}
const BOQ = { id: "boq-1", version: 2, title: "Villa 21", customerApprovedAt: null }
const CO = { id: "co-1", boqRevisionId: "boq-1", esignatureRequestId: "req-1" }

describe("findBoqWithoutCustomerApproval: change-order e-signature (EXC-ITEM-15 / 16)", () => {
  test("a BOQ whose change order is fully e-signed is NOT flagged", async () => {
    const db = fakeDb({ boqs: [BOQ], changeOrders: [CO], signers: [{ requestId: "req-1", status: "signed" }, { requestId: "req-1", status: "signed" }] })
    expect(await svc.findBoqWithoutCustomerApproval(db, "org-1", "proj-1")).toHaveLength(0)
  })

  test("a partly-signed change order does not clear the BOQ", async () => {
    const db = fakeDb({ boqs: [BOQ], changeOrders: [CO], signers: [{ requestId: "req-1", status: "signed" }, { requestId: "req-1", status: "pending" }] })
    const out = await svc.findBoqWithoutCustomerApproval(db, "org-1", "proj-1")
    expect(out.map((r) => r.id)).toEqual(["boq-1"])
  })

  test("a change order with no signers on record does not clear the BOQ", async () => {
    const db = fakeDb({ boqs: [BOQ], changeOrders: [CO], signers: [] })
    expect(await svc.findBoqWithoutCustomerApproval(db, "org-1", "proj-1")).toHaveLength(1)
  })

  test("signatures on ANOTHER request or another BOQ's change order do not clear this BOQ", async () => {
    const db = fakeDb({ boqs: [BOQ], changeOrders: [CO, { id: "co-2", boqRevisionId: "boq-9", esignatureRequestId: "req-2" }], signers: [{ requestId: "req-2", status: "signed" }, { requestId: "req-1", status: "declined" }] })
    expect(await svc.findBoqWithoutCustomerApproval(db, "org-1", "proj-1")).toHaveLength(1)
  })

  test("with no change order at all, the BOQ is still flagged as before", async () => {
    expect(await svc.findBoqWithoutCustomerApproval(fakeDb({ boqs: [BOQ] }), "org-1", "proj-1")).toHaveLength(1)
  })
})
