/// <reference types="bun-types" />
// Who may type a task's completion percentage, through each route that can: a member session, or a key acting for a member,
// is refused with 403 and nothing is written; a manager (PROJEXA's pm) or above passes; other task edits are unchanged.
//
// Run: bun test --isolate src/lib/supabase/task-completion-role.test.ts
import { beforeEach, describe, expect, mock, test } from "bun:test"
import { actingPersonDouble, ACTING_HEADERS } from "./__test-helpers__/acting-person-double"
import { maySetTaskCompletion } from "./role-rank"

class ServiceError extends Error {
  status = 400
}

let role = "member"
let viaKey = false
const user = () => ({ id: "user-1", role })

mock.module("@/lib/supabase/auth-guard", () => ({
  ...actingPersonDouble(() => user()),
  requireAuthOrApiKey: mock(async () => ({
    orgId: "org-1",
    dbUser: viaKey ? null : user(),
    apiKey: viaKey ? { id: "key-1", name: "PROJEXA", scopes: ["read", "write"] } : null,
    response: null,
  })),
  requireAuth: mock(async () => ({ orgId: "org-1", dbUser: user(), response: null })),
  requireRoleOrScope: mock(() => null),
  requireRole: mock(() => null),
  requireOrg: mock(() => null),
}))
mock.module("@/lib/services/pms-enablement-service", () => ({ requirePmsEnabled: mock(async () => {}), ServiceError }))
const updateIssue = mock(async () => ({ id: "task-1" }))
mock.module("@/lib/services/pms-issue-service", () => ({ updateIssue, getIssue: mock(async () => ({})), ServiceError }))
const setManually = mock(async () => ({ issueId: "task-1" }))
mock.module("@/lib/services/construction-progress-service", () => ({
  setActivityCompletionManually: setManually,
  getActivityCompletionProvenance: mock(async () => ({})),
  ServiceError,
}))

type Handler = (request: never, context: never) => Promise<Response>
const call = async (path: string, body: object) => {
  const { PATCH } = (await import(path)) as { PATCH: Handler }
  const request = new Request("http://localhost/x", { method: "PATCH", headers: viaKey ? ACTING_HEADERS : {}, body: JSON.stringify(body) })
  return PATCH(request as never, { params: Promise.resolve({ id: "task-1" }) } as never)
}

const TASK = "@/app/api/v1/projexa/schedule/[id]/route"
const COMPLETION = "@/app/api/v1/projexa/schedule/[id]/completion/route"
const PMS = "@/app/api/pms/issues/[id]/route"

beforeEach(() => {
  role = "member"
  viaKey = false
  updateIssue.mockClear()
  setManually.mockClear()
})

describe("maySetTaskCompletion", () => {
  test("manager and above only; an unknown or absent role is refused", () => {
    for (const r of ["manager", "senior_professional", "branch_manager", "admin", "veridian_admin"]) expect(maySetTaskCompletion(r)).toBe(true)
    for (const r of ["member", "team_member", "viewer", "client_viewer", "nobody", "", null, undefined]) expect(maySetTaskCompletion(r)).toBe(false)
  })
})

describe("the routes that set a completion percentage", () => {
  const cases = [
    { path: TASK, key: false },
    { path: TASK, key: true },
    { path: COMPLETION, key: false },
    { path: COMPLETION, key: true },
  ]

  for (const { path, key } of cases) {
    test(`${path} (${key ? "key" : "session"}): a member is refused, a manager passes`, async () => {
      viaKey = key
      for (const percent of [40, 0]) expect((await call(path, { completionPercentage: percent, note: "n" })).status).toBe(403)
      expect(updateIssue).toHaveBeenCalledTimes(0)
      expect(setManually).toHaveBeenCalledTimes(0)

      role = "manager"
      expect((await call(path, { completionPercentage: 40, note: "n" })).status).toBe(200)
      expect(updateIssue.mock.calls.length + setManually.mock.calls.length).toBe(1)
    })
  }

  for (const path of [TASK, PMS]) {
    test(`${path}: a member still edits the rest of a task`, async () => {
      expect((await call(path, { title: "Renamed" })).status).toBe(200)
      expect(updateIssue).toHaveBeenCalledTimes(1)
    })
  }
})

describe("PATCH /api/pms/issues/[id] passes on only the fields the screens send", () => {
  const passed = () => (updateIssue.mock.calls as unknown as unknown[][])[0][2]
  const sent = { title: "T", description: "D", statusId: "s", priority: "high", typeId: "ty", assigneeIds: ["u"] }

  test("each field the board and the issue panel send reaches the update", async () => {
    expect((await call(PMS, sent)).status).toBe(200)
    expect(passed()).toEqual(sent)
  })

  test("any other field is left out, for a manager too", async () => {
    role = "manager"
    const other = { completionPercentage: 40, isArchived: true, projectId: "p", orgId: "o", number: 9, createdById: "u" }
    expect((await call(PMS, { title: "T", ...other })).status).toBe(200)
    expect(passed()).toEqual({ title: "T" })
  })
})
