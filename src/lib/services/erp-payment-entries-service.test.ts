// Review Framework Wave B (2026-07-16): tests the Payment Entries approval
// state machine's pure guards directly -- amountFor/assertCanSubmit/
// assertCanResubmit/assertCanCancel -- rather than exercising
// submitPaymentEntry/resubmitPaymentEntry/etc end-to-end, matching this
// repo's established pattern of not touching withTenantContext/a live DB
// from a .test.ts file (see approval-workflow-service.test.ts's own header
// note, and task-service.test.ts/handover-protocol.test.ts before it).
//
// "Can't approve twice" and "can't approve your own entry" are NOT
// re-implemented by this service -- both are enforced entirely by the
// shared Wave 51 engine's own decideApprovalStep (the already-decided 409
// check and isSelfApproval respectively, approval-workflow-service.ts lines
// ~268-277), which this service calls into unchanged and re-exports
// isSelfApproval from, rather than duplicating. isSelfApproval's own pure
// logic is already fully covered by approval-workflow-service.test.ts; this
// file adds one thin test confirming the re-export itself is wired
// correctly, so a future refactor that breaks the re-export fails a test
// here too, not just at the approval-workflow-service layer.
/// <reference types="bun-types" />
import { describe, expect, test } from "bun:test"
import { amountFor, assertCanSubmit, assertCanResubmit, assertCanCancel, isSelfApproval, ServiceError } from "./erp-payment-entries-service"

describe("amountFor -- pay vs receive amount resolution", () => {
  test("a 'pay' entry moves by paidAmount", () => {
    expect(amountFor({ paymentType: "pay", paidAmount: "500.00", receivedAmount: "0" })).toBe(500)
  })

  test("a 'receive' entry moves by receivedAmount", () => {
    expect(amountFor({ paymentType: "receive", paidAmount: "0", receivedAmount: "1250.50" })).toBe(1250.5)
  })
})

describe("assertCanSubmit -- only a draft entry can start its first approval round", () => {
  test("allows a draft entry", () => {
    expect(() => assertCanSubmit("draft")).not.toThrow()
  })

  for (const status of ["submitted", "approved", "rejected", "cancelled"] as const) {
    test(`rejects a '${status}' entry with a 409 ServiceError`, () => {
      expect(() => assertCanSubmit(status)).toThrow(ServiceError)
      try {
        assertCanSubmit(status)
        throw new Error("expected assertCanSubmit to throw")
      } catch (err) {
        expect(err).toBeInstanceOf(ServiceError)
        expect((err as ServiceError).status).toBe(409)
      }
    })
  }
})

describe("assertCanResubmit -- rejected entries can be resubmitted, nothing else can", () => {
  test("allows a rejected entry (the Owner's explicit 'rejected entries can be resubmitted' rule)", () => {
    expect(() => assertCanResubmit("rejected")).not.toThrow()
  })

  for (const status of ["draft", "submitted", "approved", "cancelled"] as const) {
    test(`rejects a '${status}' entry -- resubmit is only for entries that were actually rejected`, () => {
      expect(() => assertCanResubmit(status)).toThrow(ServiceError)
      try {
        assertCanResubmit(status)
        throw new Error("expected assertCanResubmit to throw")
      } catch (err) {
        expect(err).toBeInstanceOf(ServiceError)
        expect((err as ServiceError).status).toBe(409)
      }
    })
  }
})

describe("assertCanCancel -- a maker can withdraw a draft or a rejected entry, nothing else", () => {
  test("allows a draft entry", () => {
    expect(() => assertCanCancel("draft")).not.toThrow()
  })

  test("allows a rejected entry", () => {
    expect(() => assertCanCancel("rejected")).not.toThrow()
  })

  for (const status of ["submitted", "approved", "cancelled"] as const) {
    test(`rejects a '${status}' entry -- can't withdraw something already live in a workflow or finalized`, () => {
      expect(() => assertCanCancel(status)).toThrow(ServiceError)
    })
  }
})

describe("isSelfApproval re-export -- separation of duties (maker != checker)", () => {
  test("flags the same user who created the workflow instance trying to decide it", () => {
    expect(isSelfApproval("maker_1", "maker_1")).toBe(true)
  })

  test("does not flag a genuinely different approver", () => {
    expect(isSelfApproval("maker_1", "approver_2")).toBe(false)
  })
})
