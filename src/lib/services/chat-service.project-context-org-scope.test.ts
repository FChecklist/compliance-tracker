/// <reference types="bun-types" />
// R-A4 (Phase 2, 2026-12-09): fetchContextEntitySummary's "project" case read a
// project by id with no org predicate, so a conversation whose context pointed
// at another org's project id could read that project's name and description.
// The other cases in the same switch were already tenant-scoped by the
// transaction, but the transaction does not itself add org_id to the WHERE.
// This test renders the real WHERE clause to SQL and asserts the org predicate.
import { afterEach, describe, mock, test, expect } from "bun:test"
import { PgDialect } from "drizzle-orm/pg-core"
import * as realTenantScoped from "@/lib/db/tenant-scoped"

describe("fetchContextEntitySummary -- R-A4: project context lookup is scoped to the caller's org", () => {
  afterEach(async () => {
    mock.restore()
    await mock.module("@/lib/db/tenant-scoped", () => realTenantScoped)
  })

  test("the projects findFirst WHERE filters by org_id as well as id", async () => {
    const orgId = "org-r-a4-caller"
    const projectId = "proj-owned-by-other-org"
    const seenWhere: unknown[] = []

    const fakeDb = {
      query: {
        projects: {
          findFirst: mock(async (args: { where: unknown }) => {
            seenWhere.push(args.where)
            return undefined
          }),
        },
      },
    }

    await mock.module("@/lib/db/tenant-scoped", () => ({
      ...realTenantScoped,
      withTenantContext: mock(async (_ctx: { orgId: string }, fn: (db: unknown) => Promise<unknown>) => fn(fakeDb)),
    }))

    const { fetchContextEntitySummary } = await import("./chat-service")
    await fetchContextEntitySummary(orgId, "user-r-a4", {
      contextEntityType: "project",
      contextEntityId: projectId,
    } as never)

    expect(seenWhere).toHaveLength(1)
    const rendered = new PgDialect().sqlToQuery(seenWhere[0] as never)
    expect(rendered.sql).toContain('"org_id"')
    expect(rendered.params).toContain(orgId)
    expect(rendered.params).toContain(projectId)
  })
})
