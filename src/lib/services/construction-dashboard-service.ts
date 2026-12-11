// Wave 121 (PROJEXA foundation) -- Project Dashboard (Budget/Revenue/
// Expenses/Progress/Delay/Photos/Tasks) and the Company -> Project
// drill-down. Query-time aggregation, modeled directly on
// kpi-hub-service.ts's per-category `db.select().groupBy()` pattern --
// no denormalized summary columns on `projects`, matching this codebase's
// existing convention (erp-financial-report-service.ts, erp-budget-
// service.ts's getBudgetVariance).
//
// Note: `projects` has no `departmentId` column (confirmed against
// schema.ts) -- the "Department" level of the Company->Department->Project
// hierarchy is approximated via the project lead's department
// (`projects.leadUserId` -> `users.departmentId`), not a direct FK. This is
// documented here rather than silently treated as exact.
// R75 Part 5 (W-PROD): erpSalesInvoices/erpBudgetLineItems/erpBudgets/
// erpCostCenters/constructionExpenseEntries/pmsIssues/documents/
// erpPurchaseOrders (and drizzle-orm's gte/lte/isNotNull) dropped from this
// import -- getOrgDashboardWithDb's six independent grouped aggregates that
// used them via the query builder now run as one consolidated raw-SQL
// statement (table names spelled out as compliance.<table> there instead).
// Still real, live tables -- just no longer referenced as drizzle schema
// symbols from this file.
// R75 Part 5 step 2: constructionActivities dropped -- its findMany() is now
// part of the raw-SQL activity/progress consolidation below (a LEFT JOIN
// LATERAL against compliance.construction_activities). constructionWork-
// ProgressEntries was already unused before this change (pre-existing dead
// import, confirmed by diffing against origin/main before removing it here
// rather than leaving it to look related to this pass).
import { projects, products, users, constructionBoqs, constructionBoqLineItems, clients } from "@/lib/db"
import { withTenantContext, type TenantDb } from "@/lib/db/tenant-scoped"
// isNull dropped alongside the BOQ chain's old isNull(constructionBoqLineItems.parentLineItemId) -- now `cbli.parent_line_item_id IS NULL` in raw SQL.
import { and, eq, inArray, sql } from "drizzle-orm"
import { ServiceError } from "./compliance-service"
import { lockCreateDedupeKey, createdWithinDedupeWindow } from "./create-dedupe"
// R39/R-51 (D-3): reuses the SAME earnedValueReport construction-reports-
// service.ts exposes as the "earned-value" named report -- NOT a second
// summation path. This is a real circular import (construction-reports-
// service.ts also imports getProjectDashboard FROM this file) -- safe here
// because both references are only ever called from inside an async
// function body, never at module-evaluation top level, so ESM's live
// bindings resolve correctly by call time either direction.
//
// R43_MGR_01 (2026-08-27): computeEarnedValue and EvLineItem are the pure,
// no-DB-call half of earnedValueReport() -- getOrgDashboard batches its own
// BOQ/progress reads and calls this directly (see below) instead of calling
// earnedValueReport() once per project. Same circular-import safety as
// earnedValueReport above (call-time only, never module-evaluation time).
// R67 E-06 (R-108): sumRootLineBudgets is the ONE definition of "this
// project's budget" -- the dashboard tile, the Project Status report and the
// Cost Variance screen all read it, so the three can no longer disagree. Same
// call-time-only circular-import safety as computeEarnedValue above.
import { computeEarnedValue, sumRootLineBudgets, computeCategoryProgress, foldProgressAcrossRevisions, loadProgressSourceRows, type EvLineItem, type CategoryProgressRow, type ProgressSourceRow, type RevisionLineRef } from "./construction-reports-service"
import { isConstructionEnabledForOrgWithDb } from "./construction-enablement-service"
// R67 F-27 (R-243): a 60 s per-project cache, busted by the write paths through
// one helper. It lives in its own dependency-free module because the writers
// that must bust it (progress, BOQ, expense) would otherwise have to import
// THIS file, which already sits in a deliberate cycle with
// construction-reports-service.ts -- see project-dashboard-cache.ts's header.
import { readDashboardCache, writeDashboardCache } from "./project-dashboard-cache"
export { ServiceError }

// Lists the org's active Products (business lines a new Project nests
// under, e.g. "Villa Projects", "Commercial & Office Fit-outs") -- feeds
// the Product picker in PROJEXA's Create Project dialog. Read-only, no
// construction-specific filter (a Project's productId FK doesn't
// distinguish construction vs any other domain -- see createProject below).
export async function listActiveProducts(ctx: { orgId: string }) {
  return withTenantContext({ orgId: ctx.orgId }, (db) =>
    db.query.products.findMany({
      where: and(eq(products.orgId, ctx.orgId), eq(products.isActive, true)),
      columns: { id: true, name: true },
      orderBy: (t, { asc }) => asc(t.name),
    })
  )
}

// R67 F-03: the cheap project-picker read. Every PROJEXA project-scoped page
// resolved its project by calling GET /dashboard -- getOrgDashboard(), which
// is the earned-value/BOQ/invoice aggregate measured at 1.4-4.0 s -- purely
// to learn a project's id and name, before a single byte of HTML was sent.
// This is the same answer from ONE indexed read of `projects` inside ONE
// withTenantContext transaction: no BOQ, no progress entries, no invoices.
// `status` is the real pms_project_status lifecycle column (schema.ts), not
// isActive -- callers that want to show "active/on_hold/completed" next to
// the name now can, without a second round trip.
export type SelectableProject = { id: string; name: string; status: string }

export async function listProjectsForSelection(ctx: { orgId: string }): Promise<SelectableProject[]> {
  return withTenantContext({ orgId: ctx.orgId }, (db) =>
    db.query.projects.findMany({
      where: and(eq(projects.orgId, ctx.orgId), eq(projects.isActive, true)),
      columns: { id: true, name: true, status: true },
      orderBy: (t, { asc }) => asc(t.name),
    })
  )
}

// BUILD-002 WP-03: `status` lets the "New project with my AI" flow create the placeholder shell as
// 'planning' (src/lib/project-shell.ts); absent, the column default ('active') applies exactly as before.
export type ProjectInput = {
  /** Optional: PROJEXA has one product. Absent, the org's own "PROJEXA" product is used (created on first use). */
  productId?: string
  name: string
  description?: string
  clientId?: string
  startDate?: string
  targetDate?: string
  status?: "planning" | "active"
}

/**
 * The product a new project belongs to. PROJEXA users never choose one: absent productId, it is the org's own "PROJEXA" product
 * (created on first use). A supplied productId must belong to the org (404 otherwise). Shared by createProject and every
 * path that ends in it (from-document), so the default lives in one place.
 */
export async function resolveProjectProduct(db: TenantDb, orgId: string, productId?: string | null) {
  if (productId?.trim()) {
    const product = await db.query.products.findFirst({ where: and(eq(products.id, productId), eq(products.orgId, orgId)) })
    if (!product) throw new ServiceError("Product not found for this organisation", 404)
    return product
  }
  const existing = await db.query.products.findFirst({ where: and(eq(products.orgId, orgId), eq(products.slug, "projexa")) })
  if (existing) return existing
  const [created] = await db.insert(products).values({ orgId, name: "PROJEXA", slug: "projexa" }).returning()
  return created
}

// Closes the one real gap found in a 2026-07-18 production-readiness pass:
// every other PROJEXA entity (RFIs, submittals, punch list, ...) has a real
// create path, but Projects itself -- the entity everything else nests
// under -- had none. This is what "create new project" in VeriChat's
// Discuss mode should have actually triggered (Discuss is a free-form LLM
// endpoint with no dispatch capability by design -- see discuss/route.ts --
// so the real fix is giving the product a genuine Create Project form, the
// same pattern every other module already follows, not making Discuss
// pretend to run actions it can't).
//
// ctx.userId is the caller's real user id when authenticated via session,
// but PROJEXA's own server calls VERIDIAN via a per-org API key -- in that
// path ctx.userId is the *key's* id (api_keys.id), not a row in `users`.
// Unlike constructionRfis.raisedById (no FK), projects.leadUserId has a
// real FK to users.id, so blindly writing ctx.userId here 500s every
// API-key-authenticated create (caught live while verifying this endpoint,
// not by typecheck/lint). isRealUser lets the caller say whether ctx.userId
// actually resolves to a `users` row.
/** skipDuplicateGuard: for a caller that already has its own retry key (from-document claims the file); see the guard below. */
export async function createProject(ctx: { orgId: string; userId: string; isRealUser?: boolean; skipDuplicateGuard?: boolean }, input: ProjectInput) {
  if (!input.name?.trim()) throw new ServiceError("name is required", 400)

  return withTenantContext({ orgId: ctx.orgId, userId: ctx.userId }, async (db) => {
    // The product is resolved FIRST so a productId that is not this organisation's is refused (404) whether or not a duplicate exists.
    const product = await resolveProjectProduct(db, ctx.orgId, input.productId)
    // 2026-10-20 (Sumeet UI audit, defect 3): a create that outlives PROJEXA's wait is retried by the user and stored a second
    // identical project. Same org + same name (trimmed, case-insensitive) + same creating user inside the last 2 minutes IS the
    // same create: the ORIGINAL row is returned. Only when the caller is a real user row (leadUserId is what identifies "same
    // user"); an API-key caller with no user is never de-duplicated. See create-dedupe.ts for the lock and window.
    if (ctx.isRealUser && !ctx.skipDuplicateGuard) {
      const nameKey = input.name.trim().toLowerCase()
      await lockCreateDedupeKey(db, ["project", ctx.orgId, ctx.userId, nameKey])
      const [existing] = await db.select().from(projects)
        .where(and(
          eq(projects.orgId, ctx.orgId),
          eq(projects.leadUserId, ctx.userId),
          sql`lower(btrim(${projects.name})) = ${nameKey}`,
          createdWithinDedupeWindow(projects.createdAt),
        ))
        .orderBy(sql`${projects.createdAt} asc`)
        .limit(1)
      if (existing) return existing
    }

    const [row] = await db.insert(projects).values({
      orgId: ctx.orgId, productId: product.id, name: input.name.trim(),
      description: input.description?.trim() || null,
      clientId: input.clientId || null,
      startDate: input.startDate || null,
      targetDate: input.targetDate || null,
      leadUserId: ctx.isRealUser ? ctx.userId : null,
      ...(input.status ? { status: input.status } : {}),
    }).returning()
    return row
  })
}

// BUILD-002 WP-03: the project's own fields, changed by an AI (update_project) or a person. Before this
// only updateProjectValue() existed, so nothing could rename a project or move its dates. Every field is
// optional and only the fields present are written; an empty patch is refused (not silently a no-op) so a
// misspelled key cannot report success while changing nothing. A rename is what ends a shell
// (src/lib/project-shell.ts): the row stays 'planning' until a person moves it.
export type ProjectPatch = {
  name?: string
  description?: string | null
  clientId?: string | null
  startDate?: string | null
  targetDate?: string | null
  projectValue?: number | null
  vatRatePercent?: number
  retentionPercent?: number
}

const PROJECT_PATCH_KEYS = ["name", "description", "clientId", "startDate", "targetDate", "projectValue", "vatRatePercent", "retentionPercent"] as const

const isoDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value

/** Refuses a patch that names nothing or names a value the columns cannot hold, before a transaction opens. */
function validateProjectPatch(patch: ProjectPatch): void {
  if (PROJECT_PATCH_KEYS.every((k) => patch[k] === undefined)) throw new ServiceError("Nothing to update: send at least one of " + PROJECT_PATCH_KEYS.join(", "), 400)
  if (patch.name !== undefined && (typeof patch.name !== "string" || patch.name.trim() === "")) throw new ServiceError("name cannot be empty", 400)
  for (const key of ["startDate", "targetDate"] as const) {
    const v = patch[key]
    if (v !== undefined && v !== null && (typeof v !== "string" || !isoDate(v))) throw new ServiceError(`${key} must be a date written YYYY-MM-DD`, 400)
  }
  validateProjectNumbers(patch)
}

function validateProjectNumbers(patch: ProjectPatch): void {
  const value = patch.projectValue
  if (value !== undefined && value !== null && (typeof value !== "number" || !Number.isFinite(value) || value < 0)) {
    throw new ServiceError("projectValue must be a non-negative number or null", 400)
  }
  for (const key of ["vatRatePercent", "retentionPercent"] as const) {
    const v = patch[key]
    if (v !== undefined && (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 100)) throw new ServiceError(`${key} must be a number from 0 to 100`, 400)
  }
}

/** The columns of a validated patch, only for the fields it names. */
function projectPatchColumns(patch: ProjectPatch) {
  return {
    ...(patch.name !== undefined ? { name: patch.name.trim() } : {}),
    ...(patch.description !== undefined ? { description: patch.description === null ? null : patch.description.trim() || null } : {}),
    ...(patch.clientId !== undefined ? { clientId: patch.clientId || null } : {}),
    ...(patch.startDate !== undefined ? { startDate: patch.startDate || null } : {}),
    ...(patch.targetDate !== undefined ? { targetDate: patch.targetDate || null } : {}),
    ...(patch.projectValue !== undefined ? { projectValue: patch.projectValue === null ? null : String(patch.projectValue) } : {}),
    ...(patch.vatRatePercent !== undefined ? { vatRatePercent: String(patch.vatRatePercent) } : {}),
    ...(patch.retentionPercent !== undefined ? { retentionPercent: String(patch.retentionPercent) } : {}),
  }
}

export async function updateProjectDetails(ctx: { orgId: string; userId?: string }, projectId: string, patch: ProjectPatch) {
  validateProjectPatch(patch)

  return withTenantContext({ orgId: ctx.orgId, userId: ctx.userId }, async (db) => {
    const project = await db.query.projects.findFirst({ where: and(eq(projects.id, projectId), eq(projects.orgId, ctx.orgId)) })
    if (!project) throw new ServiceError("Project not found", 404)
    if (patch.clientId) {
      const client = await db.query.clients.findFirst({ where: and(eq(clients.id, patch.clientId), eq(clients.orgId, ctx.orgId)) })
      if (!client) throw new ServiceError("Client not found for this organisation", 404)
    }
    const startDate = patch.startDate !== undefined ? patch.startDate : project.startDate
    const targetDate = patch.targetDate !== undefined ? patch.targetDate : project.targetDate
    if (startDate && targetDate && targetDate < startDate) throw new ServiceError("targetDate cannot be before startDate", 400)

    const [row] = await db.update(projects)
      .set({ ...projectPatchColumns(patch), updatedAt: new Date() })
      .where(and(eq(projects.id, projectId), eq(projects.orgId, ctx.orgId)))
      .returning()
    return row
  })
}

// lf-b2-ai-crud GROUP 3 (archive_project): the project's lifecycle status (pms_project_status). "cancelled" or "completed" is how a project is
// archived; "active", "planning" or "paused" brings it back. Nothing is deleted and every record of the project stays. The project must be in the
// organisation (404 otherwise); a status outside the list is 400.
export const PROJECT_STATUSES = ["planning", "active", "paused", "completed", "cancelled"] as const
export type ProjectStatus = (typeof PROJECT_STATUSES)[number]

export async function updateProjectStatus(ctx: { orgId: string; userId?: string }, projectId: string, status: string) {
  if (!(PROJECT_STATUSES as readonly string[]).includes(status)) throw new ServiceError(`status must be one of: ${PROJECT_STATUSES.join(", ")}`, 400)
  return withTenantContext({ orgId: ctx.orgId, userId: ctx.userId }, async (db) => {
    const project = await db.query.projects.findFirst({ where: and(eq(projects.id, projectId), eq(projects.orgId, ctx.orgId)) })
    if (!project) throw new ServiceError("Project not found", 404)
    const [row] = await db.update(projects)
      .set({ status: status as ProjectStatus, updatedAt: new Date() })
      .where(and(eq(projects.id, projectId), eq(projects.orgId, ctx.orgId)))
      .returning()
    return row
  })
}

// Point 121: sets (or clears, with null) the user-entered project value.
// Wins over the PO-derived fallback at read time -- see getProjectDashboard.
export async function updateProjectValue(ctx: { orgId: string }, projectId: string, projectValue: number | null) {
  return withTenantContext({ orgId: ctx.orgId }, async (db) => {
    const project = await db.query.projects.findFirst({ where: and(eq(projects.id, projectId), eq(projects.orgId, ctx.orgId)) })
    if (!project) throw new ServiceError("Project not found", 404)
    const [row] = await db.update(projects)
      .set({ projectValue: projectValue !== null ? String(projectValue) : null, updatedAt: new Date() })
      .where(eq(projects.id, projectId))
      .returning()
    return row
  })
}

// ─── R67 D-62: ONE project-money model ───────────────────────────────────────
//
// The defect (audit R-202): the same project told three different money stories
// one click apart. The home dashboard showed getOrgDashboard's per-project
// `value` (the active BOQ's ROOT line-item total). /dashboard/project showed
// getProjectDashboard's `projectValue` (the user-entered figure, falling back to
// the sum of linked purchase orders) NEXT TO its `contractValue` (the earned-
// value contract total). The Project Status report showed a third arrangement of
// the same numbers. None of them was wrong on its own; nothing named which
// question each answered, so they read as three answers to one question.
//
// The fix is not a new number. It is naming the three facts once, here, and
// making every screen read this one helper:
//
//   contractValue  -- what the BOQ says this job is worth (root lines only, the
//                     same D-3/B-3 no-double-counting rule computeEarnedValue
//                     uses). null when the project has no active BOQ.
//   projectValue   -- the COMMERCIAL value: the figure a human entered, else the
//                     sum of the purchase orders raised against the project.
//                     null when neither exists, NEVER 0 -- "nobody has set a
//                     project value" and "this project is worth nothing" are
//                     different facts and only one of them is ever true here.
//   earnedValue    -- how much of the contract has actually been earned.
//
// projectValue deliberately does NOT fall back to the BOQ. That is Rajat's
// standing ruling, recorded on the projects.projectValue column itself in
// schema.ts: the commercial value of a job is a PO/user-entered fact, not a
// restatement of its scope. Falling back would silently make contractValue and
// projectValue the same number for every project that has a BOQ and no PO --
// which is exactly the "three stories" confusion in a new disguise.
//
// projectValueSource is returned so a screen can SAY which of the two sources it
// is showing, rather than presenting a derived figure as if it had been typed.
//
// R67 integration note: this helper is now the SINGLE implementation of Point
// 121's "entered wins, else the PO sum, else null" rule. Lane F-27's batched
// getProjectDashboards() had its own private resolveProjectValue() applying the
// identical rule to its SQL row; that copy is gone and the batch calls this,
// so the portfolio path, the per-project path and the Project Status report can
// never drift apart again.
export type ProjectValueSource = "entered" | "purchase_orders" | null

export type ProjectMoney = {
  contractValue: number | null
  projectValue: number | null
  projectValueSource: ProjectValueSource
  earnedValue: number | null
}

/**
 * Pure: every caller has already read these four inputs on its own already-open
 * transaction, so this adds no query of its own and can be unit-tested directly.
 * A 0 that was really read stays 0; only a genuinely absent figure is null.
 */
export function resolveProjectMoney(input: {
  /** projects.projectValue, already Number()'d, or null when the column is null. */
  enteredProjectValue: number | null
  /** SUM(erp_purchase_orders.grand_total) for this project, or null when there are none. */
  purchaseOrderTotal: number | null
  /** The active BOQ's root-line total, or null when the project has no active BOQ. */
  boqContractValue: number | null
  /** computeEarnedValue()'s earnedValue for the active BOQ, or null. */
  earnedValue: number | null
}): ProjectMoney {
  const projectValue =
    input.enteredProjectValue !== null
      ? input.enteredProjectValue
      : input.purchaseOrderTotal !== null
        ? input.purchaseOrderTotal
        : null
  const projectValueSource: ProjectValueSource =
    input.enteredProjectValue !== null ? "entered" : input.purchaseOrderTotal !== null ? "purchase_orders" : null
  return {
    contractValue: input.boqContractValue,
    projectValue,
    projectValueSource,
    earnedValue: input.earnedValue,
  }
}

export type ProjectDashboard = {
  projectId: string
  projectName: string
  /**
   * R67 E-06 (R-108): THE BOQ-DERIVED BUDGET -- the sum of computedBudget over
   * the latest non-superseded BOQ's root lines (construction-reports-service
   * .ts#sumRootLineBudgets), which is exactly what the budget-variance report
   * totals and what the Cost Variance screen prints.
   *
   * It used to be the ERP ledger figure below, which a construction org
   * typically never fills in -- so the dashboard tile said "TOTAL BUDGET AED 0"
   * and the Project Status report said "Budget 0" while Cost Variance said
   * 2,193.75, and a QS who notices stops trusting every other figure.
   *
   * null (NEVER 0) when there is no BOQ: the screens render an en dash and the
   * words "No BOQ yet", because a fabricated zero is a failed card.
   */
  budget: number | null
  /**
   * The ERP annual ledger budget (erp_budget_line_items via the project's cost
   * centre) -- a real, different concept, kept and labelled "Annual ledger
   * budget" wherever it still appears so the two can never be confused again.
   *
   * R67 D-02 (audit R-004/R-009): null (never 0) when this project's scope has
   * NO erp_budget_line_items rows at all. A budget of zero and "nobody has set
   * a budget" are different facts.
   */
  ledgerBudget: number | null
  revenue: number
  expenses: number
  progressPercent: number // average of each activity's latest logged percentComplete
  /**
   * R67 E-39: the SAME number as progressPercent, under a name that says what
   * it measures. Two different progress figures reach this screen and both
   * were called "progress"; a reader comparing 60% here with 0% there could
   * not tell they were measuring different things. progressPercent is kept
   * because other consumers read it -- these two are the names the UI uses.
   */
  progressByActivityLogPct: number
  /** R67 E-39: the SAME number as percentByValue -- earned value over contract value. */
  progressByBoqValuePct: number | null
  delayedTaskCount: number // open pms_issues past dueDate (approximation -- doesn't check status "completed" group, see comment above)
  photoCount: number
  taskCount: number
  /**
   * R67 E-39 (R-293): when these figures were computed, ISO 8601. Every tile
   * prints "as of ..." from it -- a dashboard whose data is four minutes old
   * and one whose fetch silently failed twenty minutes ago look identical
   * without it.
   */
  generatedAt: string
  // Point 121: COALESCE(user-entered projects.projectValue, SUM of linked
  // erp_purchase_orders.grandTotal). null (never 0) when NEITHER source
  // exists -- a zero project value on a dashboard reads as a real figure.
  // Deliberately NOT derived from the BOQ (Rajat's ruling, see schema.ts).
  projectValue: number | null
  /** R67 D-62: which of the two sources projectValue came from, so a screen can say so. */
  projectValueSource: ProjectValueSource
  // R42 seq24: same D-3 earnedValueReport() getOrgDashboard already
  // exposes -- null (not 0) when construction isn't enabled or no BOQ
  // exists yet. contractValue is parent-BOQ-lines-only (TC-11).
  earnedValue: number | null
  percentByValue: number | null
  contractValue: number | null
  // R67 F-27 (R-243): the "Permits Expiring" KPI's own figures. PROJEXA used
  // to fetch /api/permits?withinDays=30 as a SEPARATE request from the
  // dashboard purely to count these two numbers for one tile.
  permitsExpiringCount: number
  permitsExpiredCount: number
  // R67 F-14: both of these used to be separate client calls from PROJEXA's
  // project dashboard (/api/reports/category-progress and /api/work-progress),
  // each opening its own transaction to re-read what this one already has.
  categories: CategoryProgressRow[]
  recentEntries: RecentProgressEntry[]
}

/** The five newest progress entries, with their activity's name resolved. */
export type RecentProgressEntry = {
  id: string
  activityId: string
  // null (never the raw id) when the referenced activity is genuinely gone --
  // the same convention construction-progress-service.ts uses.
  activityName: string | null
  entryDate: string
  quantityDone: string
  percentComplete: string
}

// R67 F-27 (audit recommendation R-243) -- THE PER-PROJECT DASHBOARD IN ONE
// ROUND TRIP.
//
// WHAT THIS REPLACES. getProjectDashboard() ran about ten sequential
// aggregates against a remote pooler -- budget, revenue, expenses, the
// activity list, a DISTINCT ON over progress, task counts, photos, the PO sum,
// the active BOQ, its line items, and two more progress aggregates for earned
// value -- one awaited after another, each paying the full round-trip latency
// to ap-south-1. LCP on the per-project dashboard was 5.3 s warm.
//
// They are now ONE statement. Every figure is a CTE, they are computed
// concurrently by Postgres, and the result is one row per project. The earned
// value is deliberately NOT computed in SQL: computeEarnedValue()
// (construction-reports-service.ts) is the ONE summation path this codebase
// has for it (D-3), and reimplementing that formula in SQL would create the
// second one. The statement instead returns the same aggregates that function
// takes -- the active BOQ's line items with their summed DELTA quantity and
// their latest percentComplete -- as a JSON array, and the pure function runs
// over them in memory, unchanged, so the figure is byte-for-byte what
// earnedValueReport() would produce.
//
// A batch is the same statement with more ids: id = ANY(ARRAY[...]) and one
// row per project, which is what GET /api/v1/projexa/dashboard?projectIds=
// serves. getProjectDashboard() is that batch with one id, so the single-project
// path and the portfolio path can never drift.
type EvItemRow = {
  id: string
  boqId: string
  parentLineItemId: string | null
  rate: string | number
  amount: string | number
  breakdownPercentage: string | number | null
  /** R67 E-06: carried on the SAME line rows the earned value is computed from,
   *  so the budget and the contract value on one card can never come from two
   *  different BOQs. */
  budgetPercentage: string | number | null
  /** R-51: carried so progress logged on an earlier revision can be matched by code. */
  itemCode?: string | null
  qty?: number | null
  percent?: number | null
}

type DashboardSqlRow = {
  project_id: string
  project_name: string
  budget: number
  /** R67 D-02: how many erp_budget_line_items rows the budget CTE actually
   *  matched. 0 is the ONLY way to tell "no budget set" from "a budget that
   *  sums to zero", and coalesce(sum(...), 0) destroys that distinction. */
  budget_lines: number
  revenue: number
  expenses: number
  progress_percent: number | null
  task_count: number
  delayed_task_count: number
  photo_count: number
  permits_expiring: number
  permits_expired: number
  project_value: string | number | null
  po_total: string | number | null
  ev_items: EvItemRow[] | null
  /** R-51: per-source-line progress across the active AND superseded revisions. null/absent = fall back to the qty/percent on ev_items. */
  ev_progress?: ProgressSourceRow[] | null
  // R67 F-14's three inputs and its one payload, as json_agg'd by the CTEs
  // above. null (not []) is what a LEFT JOIN with no matching group returns.
  category_rows: { id: string; name: string }[] | null
  activity_rows: { id: string; categoryId: string | null }[] | null
  activity_percents: { activityId: string; percent: string | number }[] | null
  recent_entries: RecentProgressEntry[] | null
}

/**
 * Turns one SQL row into a ProjectDashboard, running the SHARED
 * computeEarnedValue() over the aggregates the statement returned.
 *
 * Pure and exported so the earned-value wiring is unit-testable without a DB --
 * the same convention computeHierarchicalAmount/diffLineItems follow in
 * construction-boq-service.ts.
 */
/** A SQL numeric/int that may be absent, as a number -- with 0 as the answer
 *  only when the aggregate really returned nothing to count. */
function num(value: string | number | null | undefined): number {
  return value === null || value === undefined ? 0 : Number(value)
}

/**
 * A SQL numeric that may be absent, as a number OR null -- never Number(null),
 * which is 0 and is exactly the fabricated figure resolveProjectMoney() exists
 * to avoid.
 *
 * R67 D-62 replaced this function's predecessor (a private resolveProjectValue()
 * that re-stated Point 121's rule for the SQL row) -- the rule now lives once,
 * in resolveProjectMoney() above, and this only reads the two sources out of the
 * row it is handed.
 */
export function numOrNull(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined) return null
  // R67 E-39 (R-271), folded in on rebase. E-39 wrote this same rule as its own
  // exported numberOrNull(); one function, not two, and this is the one that
  // already had every call site. Its addition is the finite check: a SQL sum()
  // over zero rows is NULL and postgres.js hands back JavaScript null, but a
  // column that arrives as a non-numeric string would otherwise become NaN and
  // be rendered as "NaN" on a tile. "Not a number" is not a figure, so it takes
  // the same "we have no figure" path as null.
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

type EarnedValueFigures = { earnedValue: number | null; percentByValue: number | null; contractValue: number | null }
const NO_EARNED_VALUE: EarnedValueFigures = { earnedValue: null, percentByValue: null, contractValue: null }

/** The SHARED computeEarnedValue(), run over the aggregates the statement
 *  returned. One summation path -- never a second one in SQL. */
function resolveEarnedValue(items: EvItemRow[], constructionEnabled: boolean, progress?: ProgressSourceRow[] | null): EarnedValueFigures {
  if (!constructionEnabled || items.length === 0) return NO_EARNED_VALUE
  let qtyByItem = new Map<string, number>()
  let latestPercentByItem = new Map<string, number>()
  if (progress) {
    // R-51: fold progress logged on ANY revision onto the active lines by item code.
    ;({ qtyByItem, latestPercentByItem } = foldProgressAcrossRevisions(
      items.map((i) => ({ id: i.id, boqId: i.boqId, itemCode: i.itemCode ?? null })),
      progress
    ))
  } else {
    for (const item of items) {
      if (item.qty !== null && item.qty !== undefined) qtyByItem.set(item.id, Number(item.qty))
      if (item.percent !== null && item.percent !== undefined) latestPercentByItem.set(item.id, Number(item.percent))
    }
  }
  const ev = computeEarnedValue(items as EvLineItem[], qtyByItem, latestPercentByItem)
  // contractValue 0 means "no scope priced yet", a real not-applicable state --
  // null, never a fabricated 0. Same convention getOrgDashboard uses.
  if (ev.contractValue <= 0) return NO_EARNED_VALUE
  return { earnedValue: ev.earnedValue, percentByValue: ev.percentByValue, contractValue: ev.contractValue }
}

/**
 * R67 E-06 (R-108): the BOQ-derived budget, off the SAME active-BOQ line rows
 * resolveEarnedValue() folds -- one read, two figures.
 *
 * sumRootLineBudgets() is the single definition (construction-reports-service
 * .ts), so the dashboard tile, the Project Status report and Cost Variance
 * cannot disagree. null (never 0) when construction is off or the project has
 * no BOQ: the tile then renders an en dash and the words "No BOQ yet".
 */
function resolveBoqBudget(items: EvItemRow[], constructionEnabled: boolean): number | null {
  if (!constructionEnabled || items.length === 0) return null
  return sumRootLineBudgets(items.map((item) => ({
    parentLineItemId: item.parentLineItemId,
    amount: Number(item.amount),
    budgetPercentage: item.budgetPercentage === null || item.budgetPercentage === undefined ? 0 : Number(item.budgetPercentage),
  })))
}

export function toProjectDashboard(row: DashboardSqlRow, constructionEnabled: boolean): ProjectDashboard {
  const ev = resolveEarnedValue(row.ev_items ?? [], constructionEnabled, row.ev_progress)
  // R67 D-62: the batch reads its two money sources out of the row and hands
  // them to the ONE shared helper -- the same call /dashboard/project and the
  // Project Status report make, so the three screens cannot disagree.
  const money = resolveProjectMoney({
    enteredProjectValue: numOrNull(row.project_value),
    purchaseOrderTotal: numOrNull(row.po_total),
    boqContractValue: ev.contractValue,
    earnedValue: ev.earnedValue,
  })
  const roundedProgress = Math.round(num(row.progress_percent))
  return {
    projectId: row.project_id,
    projectName: row.project_name,
    // R67 E-06: `budget` is the BOQ-derived figure; the ERP annual ledger sum
    // the statement returns as `ledgerBudget` below.
    budget: resolveBoqBudget(row.ev_items ?? [], constructionEnabled),
    // R67 D-02: null when the budget CTE matched no line items at all.
    ledgerBudget: num(row.budget_lines) > 0 ? num(row.budget) : null,
    revenue: num(row.revenue),
    expenses: num(row.expenses),
    progressPercent: roundedProgress,
    // R67 E-39 (R-297): the same two figures under names that say what they
    // MEASURE. Both reach the project dashboard and both were called
    // "progress", so a reader seeing 60% on one tile and 0% on another could
    // not tell they were different measurements rather than a contradiction.
    // progressPercent and percentByValue are kept as-is because other
    // consumers read them; these are the names the tiles render.
    progressByActivityLogPct: roundedProgress,
    progressByBoqValuePct: ev.percentByValue,
    delayedTaskCount: num(row.delayed_task_count),
    photoCount: num(row.photo_count),
    taskCount: num(row.task_count),
    projectValue: money.projectValue,
    projectValueSource: money.projectValueSource,
    earnedValue: money.earnedValue,
    percentByValue: ev.percentByValue,
    contractValue: money.contractValue,
    permitsExpiringCount: num(row.permits_expiring),
    permitsExpiredCount: num(row.permits_expired),
    // R67 E-39 (R-293): when these figures were computed. Every tile prints
    // "as of ..." from it, because a dashboard four minutes old and one whose
    // fetch quietly failed twenty minutes ago look identical without it. Set
    // here, at projection time, so a CACHED dashboard keeps the stamp of the
    // read it actually came from rather than being restamped on serving --
    // which would make a cache hit claim to be fresher than it is.
    generatedAt: new Date().toISOString(),
    // R67 F-14: the same pure function the named report uses, over the rows the
    // one statement already returned. An activity with no logged entry is
    // absent from activity_percents and computeCategoryProgress reads it as 0,
    // which is what the report does too.
    categories: computeCategoryProgress(
      row.category_rows ?? [],
      row.activity_rows ?? [],
      new Map((row.activity_percents ?? []).map((r) => [r.activityId, Number(r.percent)]))
    ),
    recentEntries: row.recent_entries ?? [],
  }
}


/**
 * The dashboard figures for one or more projects, in ONE statement.
 *
 * Returns a row per project that EXISTS in this org -- a projectId that does
 * not resolve is simply absent, so a caller can tell "not yours / not there"
 * from "yours, with zeros", which is the distinction a fabricated all-zero row
 * would destroy.
 */
export async function getProjectDashboards(ctx: { orgId: string }, projectIds: string[]): Promise<ProjectDashboard[]> {
  // R75 Part 2 (R-80 fix): mirrors getProjectDashboardsWithDb's own empty-id
  // early return, checked here TOO -- before ever opening a transaction --
  // so an empty projectIds array costs zero pool connections, exactly like
  // it did before this function was split. (getProjectDashboardsWithDb keeps
  // its own copy of this check too, for a caller that invokes it directly
  // with an already-open db and an empty list.)
  if (projectIds.filter((id) => typeof id === "string" && id.trim().length > 0).length === 0) return []
  return withTenantContext({ orgId: ctx.orgId }, (db) => getProjectDashboardsWithDb(db, ctx, projectIds))
}

/**
 * R75 Part 2 (R-80 investigation, 2026-09-05): db-handle-accepting variant of
 * getProjectDashboards, same pattern as getOrgDashboardWithDb above -- for a
 * caller (e.g. the assistant route's codeReference dispatch) that already
 * holds an open withTenantContext transaction. Mechanical extraction: same
 * body, `db` is now a parameter instead of a callback argument, and the
 * enablement check uses the WithDb sibling.
 */
export async function getProjectDashboardsWithDb(db: TenantDb, ctx: { orgId: string }, projectIds: string[]): Promise<ProjectDashboard[]> {
  const ids = [...new Set(projectIds.filter((id) => typeof id === "string" && id.trim().length > 0))]
  if (ids.length === 0) return []

  // R66 audit: the enablement check is itself a withTenantContext transaction
  // (product-branch-service.ts isBranchEnabledForOrg) -- run it BEFORE opening
  // this one so no request ever holds two pooled connections at once.
  const constructionEnabled = await isConstructionEnabledForOrgWithDb(db, ctx.orgId).catch(() => false)

  const cached: ProjectDashboard[] = []
  const missing: string[] = []
  for (const id of ids) {
    const hit = readDashboardCache<ProjectDashboard>(ctx.orgId, id)
    if (hit) cached.push(hit)
    else missing.push(id)
  }
  if (missing.length === 0) return ids.map((id) => cached.find((d) => d.projectId === id)).filter((d): d is ProjectDashboard => d !== undefined)

  const today = new Date().toISOString().slice(0, 10)
  // sql.join building a real ARRAY[...] literal, each element still its own
  // bound parameter: a plain JS array passed as one template parameter does NOT
  // serialize as a Postgres array (postgres.js binds it as a scalar and
  // `= ANY($1)` then fails with "malformed array literal"). Same construction
  // getOrgDashboard uses below -- see its comment for the full history.
  const idsSql = sql.join(missing.map((id) => sql`${id}`), sql`, `)

  const rows = (await db.execute(sql`
      WITH p AS (
        SELECT id, name, project_value
        FROM compliance.projects
        WHERE org_id = ${ctx.orgId} AND id = ANY(ARRAY[${idsSql}])
      ),
      budget AS (
        -- R67 D-02: the row count comes back alongside the sum so "no budget
        -- rows" can be told apart from "budget rows that sum to zero".
        SELECT cc.project_id AS project_id, coalesce(sum(bli.annual_amount), 0)::float AS total, count(bli.id)::int AS lines
        FROM compliance.erp_budget_line_items bli
        JOIN compliance.erp_budgets b ON b.id = bli.budget_id
        JOIN compliance.erp_cost_centers cc ON cc.id = b.cost_center_id
        WHERE b.org_id = ${ctx.orgId} AND cc.project_id IN (SELECT id FROM p)
        GROUP BY cc.project_id
      ),
      revenue AS (
        SELECT project_id, coalesce(sum(grand_total), 0)::float AS total
        FROM compliance.erp_sales_invoices
        WHERE org_id = ${ctx.orgId} AND project_id IN (SELECT id FROM p) AND status != 'cancelled'
        GROUP BY project_id
      ),
      expense AS (
        SELECT project_id, coalesce(sum(amount), 0)::float AS total
        FROM compliance.construction_expense_entries
        WHERE org_id = ${ctx.orgId} AND project_id IN (SELECT id FROM p)
        GROUP BY project_id
      ),
      po AS (
        SELECT project_id, sum(grand_total)::float AS total
        FROM compliance.erp_purchase_orders
        WHERE org_id = ${ctx.orgId} AND project_id IN (SELECT id FROM p)
        GROUP BY project_id
      ),
      task AS (
        SELECT project_id,
               count(*)::int AS total,
               count(*) FILTER (WHERE due_date < ${today})::int AS delayed
        FROM compliance.pms_issues
        WHERE org_id = ${ctx.orgId} AND project_id IN (SELECT id FROM p) AND is_archived = false
        GROUP BY project_id
      ),
      photo AS (
        SELECT linked_entity_id AS project_id, count(*)::int AS total
        FROM compliance.documents
        WHERE org_id = ${ctx.orgId} AND category = 'site_photo' AND linked_entity_type = 'project'
          AND linked_entity_id IN (SELECT id FROM p)
        GROUP BY linked_entity_id
      ),
      -- The "Permits Expiring" tile, on the same rules document-service.ts's
      -- listExpiringDocuments applies: latest version only, a real expiry
      -- date, within 30 days. "expired" is the subset already past.
      permit AS (
        SELECT linked_entity_id AS project_id,
               count(*)::int AS expiring,
               count(*) FILTER (WHERE expiry_date < now())::int AS expired
        FROM compliance.documents
        WHERE org_id = ${ctx.orgId} AND category = 'permit' AND linked_entity_type = 'project'
          AND linked_entity_id IN (SELECT id FROM p)
          AND is_latest_version = true
          AND expiry_date IS NOT NULL
          AND expiry_date <= now() + interval '30 days'
        GROUP BY linked_entity_id
      ),
      -- Latest logged entry per activity, then averaged: a daily-log table
      -- must not weight every historical entry equally.
      activity_latest AS (
        SELECT DISTINCT ON (e.activity_id) a.project_id, e.activity_id, e.percent_complete
        FROM compliance.construction_work_progress_entries e
        JOIN compliance.construction_activities a ON a.id = e.activity_id
        WHERE a.org_id = ${ctx.orgId} AND a.project_id IN (SELECT id FROM p)
        ORDER BY e.activity_id, e.entry_date DESC
      ),
      progress AS (
        SELECT project_id, avg(percent_complete)::float AS pct FROM activity_latest GROUP BY project_id
      ),
      -- R67 F-14 (R-215), folded onto F-27's single statement by the
      -- integration train. PROJEXA's project dashboard made two more calls of
      -- its own for these -- GET /api/reports/category-progress and
      -- GET /api/work-progress -- each opening its OWN transaction on the
      -- five-connection app_runtime pool to re-read what this statement has
      -- already read. They are three more CTEs here, not two more round trips.
      --
      -- The category ARITHMETIC is deliberately NOT done in SQL: it stays in
      -- construction-reports-service.ts's computeCategoryProgress(), the same
      -- pure function the "category-progress" named report calls, so the
      -- dashboard chart and the report cannot disagree. These CTEs only carry
      -- it its three inputs.
      cat AS (
        SELECT project_id, json_agg(json_build_object('id', id, 'name', name) ORDER BY name) AS items
        FROM compliance.construction_categories
        WHERE org_id = ${ctx.orgId} AND project_id IN (SELECT id FROM p)
        GROUP BY project_id
      ),
      -- EVERY activity, including ones that have never been logged: an
      -- unlogged activity counts as 0% in its category's average, and dropping
      -- it would silently inflate the category.
      act AS (
        SELECT project_id, json_agg(json_build_object('id', id, 'categoryId', category_id)) AS items
        FROM compliance.construction_activities
        WHERE org_id = ${ctx.orgId} AND project_id IN (SELECT id FROM p)
        GROUP BY project_id
      ),
      act_pct AS (
        SELECT project_id,
               json_agg(json_build_object('activityId', activity_id, 'percent', percent_complete)) AS items
        FROM activity_latest
        GROUP BY project_id
      ),
      -- The five most recent entries, newest first -- the same ordering
      -- construction-progress-service.ts#listProgressEntries uses, so the
      -- dashboard's "Recent progress entries" panel and the Work Progress list
      -- agree about what "recent" means. The LEFT JOIN is what makes an entry
      -- whose activity is gone report a null NAME rather than a raw id.
      recent_ranked AS (
        SELECT e.project_id, e.id, e.activity_id, a.name AS activity_name,
               e.entry_date, e.quantity_done, e.percent_complete,
               row_number() OVER (PARTITION BY e.project_id ORDER BY e.entry_date DESC, e.id DESC) AS rn
        FROM compliance.construction_work_progress_entries e
        LEFT JOIN compliance.construction_activities a ON a.id = e.activity_id
        WHERE e.org_id = ${ctx.orgId} AND e.project_id IN (SELECT id FROM p)
      ),
      recent AS (
        SELECT project_id,
               -- ::text on all three: these reach PROJEXA as the strings
               -- drizzle's numeric/date columns have always produced, and a
               -- JSON number here would silently change the payload's type.
               json_agg(json_build_object(
                 'id', id,
                 'activityId', activity_id,
                 'activityName', activity_name,
                 'entryDate', entry_date::text,
                 'quantityDone', quantity_done::text,
                 'percentComplete', percent_complete::text
               ) ORDER BY entry_date DESC, id DESC) AS items
        FROM recent_ranked
        WHERE rn <= 5
        GROUP BY project_id
      ),
      -- "Active" = latest non-superseded BOQ, version DESC then created_at
      -- DESC: the identical tiebreaker listBoqs()/scopeReport() use, kept
      -- consistent on purpose.
      active_boq AS (
        SELECT DISTINCT ON (project_id) project_id, id AS boq_id
        FROM compliance.construction_boqs
        WHERE org_id = ${ctx.orgId} AND project_id IN (SELECT id FROM p) AND status != 'superseded'
        ORDER BY project_id, version DESC, created_at DESC
      ),
      ev_line AS (
        SELECT ab.project_id, li.id, li.boq_id, li.item_code, li.parent_line_item_id, li.rate, li.amount, li.breakdown_percentage, li.budget_percentage
        FROM active_boq ab
        JOIN compliance.construction_boq_line_items li ON li.boq_id = ab.boq_id
        WHERE li.org_id = ${ctx.orgId}
      ),
      -- R-51: the lines progress may have been logged against -- the active
      -- BOQ's own lines PLUS the same project's SUPERSEDED revisions' lines.
      -- A revision creates new line rows and entries keep pointing at the old
      -- ids, so progress is aggregated per source line here and folded onto the
      -- active lines by item code in TypeScript (foldProgressAcrossRevisions).
      ev_src AS (
        SELECT ab.project_id, li.id, li.boq_id, li.item_code
        FROM active_boq ab
        JOIN compliance.construction_boqs b
          ON b.project_id = ab.project_id AND b.org_id = ${ctx.orgId} AND (b.id = ab.boq_id OR b.status = 'superseded')
        JOIN compliance.construction_boq_line_items li ON li.boq_id = b.id AND li.org_id = ${ctx.orgId}
      ),
      -- Both progress aggregates are JOINED to ev_src, so neither ever scans
      -- more of the progress table than this project's own BOQ lines.
      ev_qty AS (
        SELECT e.boq_line_item_id AS boq_line_item_id, coalesce(sum(e.quantity_done), 0)::float AS total_qty
        FROM compliance.construction_work_progress_entries e
        JOIN ev_src l ON l.id = e.boq_line_item_id
        WHERE e.entry_basis = 'DELTA'
        GROUP BY e.boq_line_item_id
      ),
      ev_pct AS (
        SELECT DISTINCT ON (e.boq_line_item_id) e.boq_line_item_id AS boq_line_item_id, e.percent_complete, e.entry_date::text AS entry_date, e.entry_basis AS entry_basis
        FROM compliance.construction_work_progress_entries e
        JOIN ev_src l ON l.id = e.boq_line_item_id
        ORDER BY e.boq_line_item_id, (e.entry_basis = 'SNAPSHOT') DESC, e.entry_date DESC
      ),
      ev_prog AS (
        SELECT s.project_id,
               json_agg(json_build_object(
                 'lineId', s.id,
                 'boqId', s.boq_id,
                 'itemCode', s.item_code,
                 'qty', coalesce(q.total_qty, 0),
                 'percent', pc.percent_complete,
                 'percentDate', pc.entry_date,
                 'percentBasis', pc.entry_basis
               )) AS items
        FROM ev_src s
        LEFT JOIN ev_qty q ON q.boq_line_item_id = s.id
        LEFT JOIN ev_pct pc ON pc.boq_line_item_id = s.id
        WHERE q.boq_line_item_id IS NOT NULL OR pc.boq_line_item_id IS NOT NULL
        GROUP BY s.project_id
      ),
      ev AS (
        SELECT l.project_id,
               json_agg(json_build_object(
                 'id', l.id,
                 'boqId', l.boq_id,
                 'itemCode', l.item_code,
                 'parentLineItemId', l.parent_line_item_id,
                 'rate', l.rate,
                 'amount', l.amount,
                 'breakdownPercentage', l.breakdown_percentage,
                 'budgetPercentage', l.budget_percentage
               )) AS items
        FROM ev_line l
        GROUP BY l.project_id
      )
      SELECT p.id AS project_id,
             p.name AS project_name,
             coalesce(budget.total, 0)::float AS budget,
             coalesce(budget.lines, 0)::int AS budget_lines,
             coalesce(revenue.total, 0)::float AS revenue,
             coalesce(expense.total, 0)::float AS expenses,
             progress.pct AS progress_percent,
             coalesce(task.total, 0)::int AS task_count,
             coalesce(task.delayed, 0)::int AS delayed_task_count,
             coalesce(photo.total, 0)::int AS photo_count,
             coalesce(permit.expiring, 0)::int AS permits_expiring,
             coalesce(permit.expired, 0)::int AS permits_expired,
             p.project_value AS project_value,
             po.total AS po_total,
             ev.items AS ev_items,
             ev_prog.items AS ev_progress,
             cat.items AS category_rows,
             act.items AS activity_rows,
             act_pct.items AS activity_percents,
             recent.items AS recent_entries
      FROM p
      LEFT JOIN budget ON budget.project_id = p.id
      LEFT JOIN revenue ON revenue.project_id = p.id
      LEFT JOIN expense ON expense.project_id = p.id
      LEFT JOIN po ON po.project_id = p.id
      LEFT JOIN task ON task.project_id = p.id
      LEFT JOIN photo ON photo.project_id = p.id
      LEFT JOIN permit ON permit.project_id = p.id
      LEFT JOIN progress ON progress.project_id = p.id
      LEFT JOIN ev ON ev.project_id = p.id
      LEFT JOIN ev_prog ON ev_prog.project_id = p.id
      LEFT JOIN cat ON cat.project_id = p.id
      LEFT JOIN act ON act.project_id = p.id
      LEFT JOIN act_pct ON act_pct.project_id = p.id
      LEFT JOIN recent ON recent.project_id = p.id
    `)) as DashboardSqlRow[]

  const fresh = rows.map((row) => toProjectDashboard(row, constructionEnabled))
  for (const dashboard of fresh) writeDashboardCache(ctx.orgId, dashboard.projectId, dashboard)

  // Original request order, so a caller can zip the result against its own ids.
  const byId = new Map([...cached, ...fresh].map((d) => [d.projectId, d]))
  return ids.map((id) => byId.get(id)).filter((d): d is ProjectDashboard => d !== undefined)
}

export async function getProjectDashboard(ctx: { orgId: string }, projectId: string): Promise<ProjectDashboard> {
  const [dashboard] = await getProjectDashboards(ctx, [projectId])
  // A project that is not this org's is absent from the result, and 404 is the
  // answer it has always given -- never a fabricated all-zero dashboard.
  if (!dashboard) throw new ServiceError("Project not found", 404)
  return dashboard
}

/**
 * R67 E-02 (R-012): the home dashboard's Filter drawer -- which absorbs the
 * retired /dashboard/hierarchy screen's Company and Department selects -- also
 * carries a date range. `from`/`to` (YYYY-MM-DD, inclusive) narrow REVENUE and
 * SPEND only, and the screen says so in words.
 *
 * They deliberately do NOT narrow contract value, earned value or the
 * percentages: those are point-in-time facts about the current BOQ, not sums
 * over a window, and pretending a date range applies to them would make the
 * bar disagree with itself. `dateRangeApplied` comes back so the screen can
 * caption the figures it really did filter.
 */
export type OrgDashboardFilters = { departmentId?: string; from?: string; to?: string }

/**
 * R67 E-01 (R-007): the home dashboard's project row needs a SECOND percentage
 * beside percentByValue -- the activity-log average -- because the two
 * genuinely disagree (activity logs are not weighted by BOQ value) and the row
 * prints the value-weighted one large with this one as small grey secondary
 * text. Pure so it can be tested without a database: it is the same
 * "latest logged entry per activity, then averaged" rule getProjectDashboard
 * has always used, lifted out so BOTH functions read from one definition
 * instead of two copies that could drift.
 *
 * null (never 0) when a project has no activities, or has activities but
 * nothing has ever been logged against any of them -- "nobody has recorded
 * progress" is not "progress is zero percent", and the dashboard rule treats a
 * fabricated 0 as a failed card.
 */
export function averageLatestPercent(percents: number[]): number | null {
  if (percents.length === 0) return null
  return Math.round(percents.reduce((sum, p) => sum + p, 0) / percents.length)
}

/**
 * R67 E-19 (R-180): entry_date comes back from db.execute() as either a string
 * (postgres.js's `date` mapping) or a Date, depending on the driver's type
 * parser. Both are reduced to YYYY-MM-DD here so the comparison that picks the
 * latest one is a plain string comparison that cannot depend on a time zone --
 * the same reason src/lib/format-date.ts pins its locale on the other side.
 */
export function isoDay(value: string | Date | null | undefined): string | null {
  if (!value) return null
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString().slice(0, 10)
  const text = String(value).trim()
  return /^\d{4}-\d{2}-\d{2}/.test(text) ? text.slice(0, 10) : null
}

/**
 * R67 E-21 (R-195/R-204/R-205/R-222): one row per project, carrying every
 * figure PROJEXA's home launchpad renders, so that screen makes exactly ONE
 * call. Before this, /dashboard/overview fanned out a second
 * `GET /dashboard/{id}` per project purely to read progressPercent -- N+1
 * round trips over the API for a number this query already has the rows for.
 *
 * Every money/percent field is `number | null` on purpose: null means "we do
 * not have this figure" (no BOQ, no budget rows, construction disabled) and
 * is rendered "Not set" by the client, while 0 means a real zero. The two are
 * different facts and the dashboard must not collapse them.
 */
export type OrgDashboardProjectSummary = {
  id: string
  name: string
  revenue: number
  expenses: number
  /** Alias of `expenses` under the name the launchpad's "spend" column uses. */
  spent: number
  taskCount: number
  delayedTaskCount: number
  /** Open, non-archived tasks with a due date that has NOT passed. */
  tasksDue: number
  /** Open, non-archived tasks whose due date has passed -- same figure as delayedTaskCount, under the launchpad's own name. */
  tasksLate: number
  /** True when at least one task carries a due date, i.e. there is a plan to be on track against. */
  hasSchedule: boolean
  /**
   * @deprecated R67 D-62 -- kept as an exact alias of contractValue so callers
   * written before the money model was named keep working. New readers use
   * contractValue, which says which of the three figures this is.
   */
  value: number | null
  /**
   * R67 E-06 (R-108): the BOQ-derived budget for this project -- the same
   * sum(computedBudget over root lines) the budget-variance report totals and
   * the Project Status report now prints. null (not 0) = no BOQ at all.
   */
  budget: number | null
  /**
   * R67 E-23: the ERP cost-centre (annual ledger) budget for this project,
   * DISTINCT from the BOQ-derived `budget` above -- same `budget`/`ledgerBudget`
   * split getProjectDashboard uses (see its own R67 E-06 note). null (not 0)
   * when this project has no ERP budget rows at all.
   */
  ledgerBudget: number | null
  /**
   * R67 F-01: PROJEXA's own overview screen used to fetch this org payload and
   * then call GET /dashboard/{id} once PER PROJECT just to read
   * getProjectDashboard().progressPercent -- an N+1 of HTTP requests, each of
   * which opened its own transaction on the five-connection app_runtime pool.
   * It is the SAME figure, computed here by one grouped query inside the
   * transaction this function already holds, so the org dashboard is a single
   * round trip.
   */
  progressPercent: number
  /**
   * R67 D-62: the SAME three facts /dashboard/project reports, from the same
   * resolveProjectMoney() helper -- so the home and the project dashboard can
   * no longer disagree about what a project is worth.
   */
  contractValue: number | null
  projectValue: number | null
  projectValueSource: ProjectValueSource
  earnedValue: number | null
  /** R67 E-21: earned value recomputed over progress logged strictly before the baseline (EARNED_VALUE_BASELINE_DAYS) -- the "vs last week" comparison. */
  earnedValuePrevWeek: number | null
  percentByValue: number | null
  /** R67 E-01: the activity-log average, deliberately distinct from percentByValue. */
  percentByActivity: number | null
  /**
   * R67 E-01: expenses have passed the contract value. Computed here, not in
   * the browser, so the "needs you" state on the home row and any other
   * consumer can never disagree about the threshold. false (not null) when
   * there is no BOQ to compare against -- an unknown contract value is not an
   * overspend claim.
   */
  spendOverValue: boolean
  /** R67 E-01: permits (documents category='permit') expiring within 30 days, this project only. */
  permitsExpiring30d: number
  /**
   * R67 E-19 (R-180): the date of the most recent work-progress entry on this
   * project, YYYY-MM-DD, or null when none has ever been recorded. The home
   * screen's summary sentence needs a third signal beside delayed tasks and
   * overspend -- "nothing has moved here in a month" -- and this is the fact it
   * is derived from. Read out of the DISTINCT ON query that already exists for
   * percentByActivity; no extra round trip.
   */
  lastProgressAt: string | null
}

export type OrgDashboardSummary = {
  totalProjects: number
  /**
   * R67 E-06 (R-108): the BOQ-derived budget across the portfolio -- the sum of
   * every project's own BOQ budget. null (NEVER 0) when not one project has a
   * BOQ; the tile then reads an en dash and "No BOQ yet" rather than the
   * "TOTAL BUDGET AED 0" that made a QS distrust the whole screen.
   */
  totalBudget: number | null
  /**
   * The ERP annual ledger sum this tile used to show, kept under its own name
   * and labelled "Annual ledger budget".
   * R67 D-02: null (never 0) when NO erp_budget_line_items row exists for any
   * project in scope.
   */
  totalLedgerBudget: number | null
  totalRevenue: number
  totalExpenses: number
  projects: OrgDashboardProjectSummary[]
  /** True when `from`/`to` narrowed the revenue and spend figures -- so the screen can caption them honestly. */
  dateRangeApplied: boolean
}

/** The "vs last week" baseline window: progress logged strictly before this date. */
export const EARNED_VALUE_BASELINE_DAYS = 7

/** Permit-expiry horizon the home row and the project dashboard both use. */
export const PERMIT_EXPIRY_HORIZON_DAYS = 30

/** Company -> [Department] -> Project drill-down. departmentId filters by the project LEAD's department (projects has no direct departmentId column -- see file header). */
export async function getOrgDashboard(ctx: { orgId: string }, filters: OrgDashboardFilters = {}): Promise<OrgDashboardSummary> {
  return withTenantContext({ orgId: ctx.orgId }, (db) => getOrgDashboardWithDb(db, ctx, filters))
}

/**
 * R75 Part 2 (R-80 investigation, 2026-09-05): db-handle-accepting variant of
 * getOrgDashboard, same pattern as isBranchEnabledForOrgWithDb/
 * isConstructionEnabledForOrgWithDb -- for a caller that already holds an
 * open withTenantContext transaction (e.g. POST /api/v1/projexa/assistant's
 * codeReference dispatch: route -> dispatchTool -> dispatchConstructionTool),
 * calling the plain getOrgDashboard() above would open a SECOND, nested
 * transaction, which assertNotNested() throws on in dev/test and silently
 * opens anyway (wasting a pool connection) in production -- verified
 * empirically against a real DB connection while investigating R-80.
 * Mechanical extraction: the body below is byte-for-byte what the
 * withTenantContext callback above used to be, with `db` now a parameter
 * instead of a callback argument, and the enablement check using the
 * WithDb sibling instead of opening its own transaction.
 */
export async function getOrgDashboardWithDb(db: TenantDb, ctx: { orgId: string }, filters: OrgDashboardFilters = {}): Promise<OrgDashboardSummary> {
  const constructionEnabled = await isConstructionEnabledForOrgWithDb(db, ctx.orgId).catch(() => false)
  const from = filters.from?.trim() || null
  const to = filters.to?.trim() || null
  const dateRangeApplied = Boolean(from || to)
  {
    let projectIds: string[] | undefined
    if (filters.departmentId) {
      const leads = await db.query.users.findMany({ where: eq(users.departmentId, filters.departmentId), columns: { id: true } })
      const leadIds = leads.map((u) => u.id)
      const scoped = leadIds.length > 0
        ? await db.query.projects.findMany({ where: and(eq(projects.orgId, ctx.orgId), inArray(projects.leadUserId, leadIds)), columns: { id: true } })
        : []
      projectIds = scoped.map((p) => p.id)
      if (projectIds.length === 0) return { totalProjects: 0, totalBudget: null, totalLedgerBudget: null, totalRevenue: 0, totalExpenses: 0, projects: [], dateRangeApplied }
    }

    const projectConditions = [eq(projects.orgId, ctx.orgId), eq(projects.isActive, true)]
    if (projectIds) projectConditions.push(inArray(projects.id, projectIds))
    // R67 D-62: projectValue comes down with the row now -- the home used to
    // have no access to it at all, which is why it showed the BOQ total where
    // /dashboard/project showed the entered/PO figure.
    const projectRows = await db.query.projects.findMany({ where: and(...projectConditions), columns: { id: true, name: true, projectValue: true } })
    const ids = projectRows.map((p) => p.id)
    if (ids.length === 0) return { totalProjects: 0, totalBudget: null, totalLedgerBudget: null, totalRevenue: 0, totalExpenses: 0, projects: [], dateRangeApplied }

    // R75 Part 5 (dashboard perf work order, W-PROD): `ids` is the ONE array
    // every query below scopes by -- built once, reused by every raw-SQL
    // ARRAY[...] construction in this function (sql.join, not a bound JS
    // array; postgres.js does not serialize a plain array parameter as
    // Postgres array syntax -- see the original BOQ query's own comment,
    // kept below, for the long version of why).
    const projectIdsSql = sql.join(ids.map((id) => sql`${id}`), sql`, `)
    const today = new Date().toISOString().slice(0, 10)
    // R67 E-21: the "vs last week" cut-off, as a plain ISO date so the
    // comparison happens in Postgres against the DATE column, not in JS.
    const baselineDate = new Date(Date.now() - EARNED_VALUE_BASELINE_DAYS * 86400000).toISOString().slice(0, 10)
    // Moved up from beside permitsByProject below -- needed here now that
    // the permit count rides the consolidated query too.
    const permitFloor = new Date()
    const permitCutoff = new Date(permitFloor)
    permitCutoff.setDate(permitCutoff.getDate() + PERMIT_EXPIRY_HORIZON_DAYS)

    // R75 Part 5 (dashboard perf work order): SIX independent grouped
    // aggregates -- revenue, expenses, tasks, budget, purchase orders,
    // expiring permits -- each used to be its own sequentially-awaited
    // statement on this function's single open transaction/connection
    // (R43_MGR_01's fix keeps everything on ONE connection deliberately; see
    // that fault's history and the work order for why `Promise.all` on this
    // same `db` handle would not achieve real parallelism anyway). None of
    // these six depends on another's output -- each was already scoped by
    // nothing but `ctx.orgId` and `ids` -- so they fold into ONE statement,
    // driven by `proj` (one row per id, so every project is present in the
    // result even where a given aggregate found zero matching rows -- the
    // same "absent = not present" shape the six separate Maps had before,
    // preserved below by only `.set()`-ing a map entry when the joined
    // column is not null). ~6 round trips -> 1. Every WHERE clause and every
    // edge-case rule below is byte-for-byte what its own removed query had
    // (R67 E-02/E-23's optional from/to window on revenue+expenses only;
    // R67 D-02's "null, not 0, when nothing matched" for the ledger budget;
    // the permit window bounded at both ends) -- see each CTE's own
    // one-line note for exactly which removed query it replaces.
    const aggRows = (await db.execute(sql`
      WITH proj AS (
        SELECT unnest(ARRAY[${projectIdsSql}]::text[]) AS project_id
      ),
      revenue AS ( -- was revenueByProject (R67 E-02/E-23: from/to narrows this one)
        SELECT project_id, coalesce(sum(grand_total), 0)::float AS total
        FROM compliance.erp_sales_invoices
        WHERE org_id = ${ctx.orgId} AND project_id = ANY(ARRAY[${projectIdsSql}]) AND status != 'cancelled'
          AND (${from}::date IS NULL OR posting_date >= ${from}::date)
          AND (${to}::date IS NULL OR posting_date <= ${to}::date)
        GROUP BY project_id
      ),
      expense AS ( -- was expensesByProject (same from/to window as revenue)
        SELECT project_id, coalesce(sum(amount), 0)::float AS total
        FROM compliance.construction_expense_entries
        WHERE org_id = ${ctx.orgId} AND project_id = ANY(ARRAY[${projectIdsSql}])
          AND (${from}::date IS NULL OR expense_date >= ${from}::date)
          AND (${to}::date IS NULL OR expense_date <= ${to}::date)
        GROUP BY project_id
      ),
      tasks AS ( -- was tasksByProject (R67 E-21: due/withDueDate ride the same count)
        SELECT project_id,
          count(*)::int AS total,
          count(*) FILTER (WHERE due_date < ${today})::int AS delayed,
          count(*) FILTER (WHERE due_date >= ${today})::int AS due,
          count(*) FILTER (WHERE due_date IS NOT NULL)::int AS with_due_date
        FROM compliance.pms_issues
        WHERE org_id = ${ctx.orgId} AND project_id = ANY(ARRAY[${projectIdsSql}]) AND is_archived = false
        GROUP BY project_id
      ),
      budget AS ( -- was budgetByProject (R67 D-02: 'lines' travels with 'total' so a zero-sum budget stays distinguishable from no budget rows at all)
        SELECT cc.project_id,
          coalesce(sum(bli.annual_amount), 0)::float AS total,
          count(bli.id)::int AS lines
        FROM compliance.erp_budget_line_items bli
        JOIN compliance.erp_budgets b ON bli.budget_id = b.id
        JOIN compliance.erp_cost_centers cc ON b.cost_center_id = cc.id
        WHERE b.org_id = ${ctx.orgId} AND cc.project_id = ANY(ARRAY[${projectIdsSql}])
        GROUP BY cc.project_id
      ),
      po AS ( -- was poByProject (R67 D-62: second half of projectValue)
        SELECT project_id, sum(grand_total) AS total
        FROM compliance.erp_purchase_orders
        WHERE org_id = ${ctx.orgId} AND project_id = ANY(ARRAY[${projectIdsSql}])
        GROUP BY project_id
      ),
      permit AS ( -- was permitsByProject (window bounded at BOTH ends -- see that removed query's long comment, unchanged, for why)
        SELECT linked_entity_id AS project_id, count(*)::int AS total
        FROM compliance.documents
        WHERE org_id = ${ctx.orgId} AND category = 'permit' AND linked_entity_type = 'project'
          AND linked_entity_id = ANY(ARRAY[${projectIdsSql}]) AND is_latest_version = true
          AND expiry_date IS NOT NULL AND expiry_date >= ${permitFloor.toISOString()}::timestamptz AND expiry_date <= ${permitCutoff.toISOString()}::timestamptz
        GROUP BY linked_entity_id
      )
      SELECT proj.project_id,
        revenue.total AS revenue_total, expense.total AS expense_total,
        tasks.total AS task_total, tasks.delayed AS task_delayed, tasks.due AS task_due, tasks.with_due_date AS task_with_due_date,
        budget.total AS budget_total, budget.lines AS budget_lines,
        po.total AS po_total, permit.total AS permit_total
      FROM proj
      LEFT JOIN revenue ON revenue.project_id = proj.project_id
      LEFT JOIN expense ON expense.project_id = proj.project_id
      LEFT JOIN tasks ON tasks.project_id = proj.project_id
      LEFT JOIN budget ON budget.project_id = proj.project_id
      LEFT JOIN po ON po.project_id = proj.project_id
      LEFT JOIN permit ON permit.project_id = proj.project_id
    `)) as {
      project_id: string
      revenue_total: number | string | null
      expense_total: number | string | null
      task_total: number | string | null
      task_delayed: number | string | null
      task_due: number | string | null
      task_with_due_date: number | string | null
      budget_total: number | string | null
      budget_lines: number | string | null
      po_total: number | string | null
      permit_total: number | string | null
    }[]

    const revenueMap = new Map<string, number>()
    const expenseMap = new Map<string, number>()
    const taskMap = new Map<string, { total: number; delayed: number; due: number; withDueDate: number }>()
    const budgetMap = new Map<string, number>()
    const poMap = new Map<string, number>()
    const permitMap = new Map<string, number>()
    // R67 D-02: mirrors budgetByProject.reduce(...) exactly -- summed only
    // over rows that actually had budget line items (a row with lines=0
    // cannot occur: the JOINs above are all INNER, so a `budget` CTE row
    // only exists when count(bli.id) >= 1).
    let totalLedgerBudgetLines = 0
    let totalLedgerBudgetSum = 0
    for (const row of aggRows) {
      if (row.revenue_total !== null) revenueMap.set(row.project_id, Number(row.revenue_total))
      if (row.expense_total !== null) expenseMap.set(row.project_id, Number(row.expense_total))
      if (row.task_total !== null) {
        taskMap.set(row.project_id, {
          total: Number(row.task_total), delayed: Number(row.task_delayed), due: Number(row.task_due), withDueDate: Number(row.task_with_due_date),
        })
      }
      if (row.budget_lines !== null) {
        budgetMap.set(row.project_id, Number(row.budget_total))
        totalLedgerBudgetLines += Number(row.budget_lines)
        totalLedgerBudgetSum += Number(row.budget_total)
      }
      // sum() over a numeric column comes back as a string from postgres-js,
      // and null when the group has no rows -- Number(null) would be 0,
      // which is exactly the fabricated figure resolveProjectMoney() exists
      // to avoid (same guard poByProject's own removed loop had).
      if (row.po_total !== null) poMap.set(row.project_id, Number(row.po_total))
      if (row.permit_total !== null) permitMap.set(row.project_id, Number(row.permit_total))
    }

    // R38 (R-50/TC-40): the dashboard's per-project "value" now derives from
    // the project's own active BOQ (root lines only, same rootBoqLineItemsOnly
    // convention as construction-reports-service.ts#scopeReport -- summing
    // children too would double-count, same D-3 rule) rather than a manually
    // typed figure. "Active" = latest non-superseded BOQ, version DESC then
    // createdAt DESC -- the identical tiebreaker construction-boq-service.ts
    // #listBoqs() and the R38-fixed scopeReport()/categoryBoqAmountsReport()
    // already use, kept consistent on purpose (three independent call sites,
    // one convention). DISTINCT ON is Postgres-native and does this in one
    // query rather than N -- there is no drizzle query-builder equivalent.
    // (projectIdsSql is now declared once, up near `ids` -- R75 Part 5.)
    //
    // R75 Part 5 step 2 (dashboard perf work order, W-PROD): this used to be
    // TWO statements -- latestBoqPerProject (DISTINCT ON), then valueByBoq
    // (db.select, scoped by activeBoqIds -- a REAL dependency on the first
    // query's output, unlike step 1's independent aggregates). Folded into
    // ONE statement via a CTE + LEFT JOIN: the DISTINCT ON still runs first,
    // as a CTE, but the dependency is now expressed IN SQL (the join
    // condition) rather than as two round trips with JS gluing them
    // together. R67 E-06's own reasoning (one query, one round trip, never a
    // per-project fan-out) is unchanged -- this only removes the SECOND
    // round trip that same reasoning had not yet closed.
    const boqRows = (await db.execute(sql`
      WITH latest_boq AS (
        SELECT DISTINCT ON (project_id) project_id, id AS boq_id
        FROM compliance.construction_boqs
        WHERE org_id = ${ctx.orgId} AND project_id = ANY(ARRAY[${projectIdsSql}]) AND status != 'superseded'
        ORDER BY project_id, version DESC, created_at DESC
      )
      SELECT lb.project_id, lb.boq_id,
        coalesce(sum(cbli.amount), 0)::float AS total,
        coalesce(sum(cbli.amount * coalesce(cbli.budget_percentage, 0) / 100.0), 0)::float AS budget
      FROM latest_boq lb
      LEFT JOIN compliance.construction_boq_line_items cbli
        ON cbli.boq_id = lb.boq_id AND cbli.parent_line_item_id IS NULL
      GROUP BY lb.project_id, lb.boq_id
    `)) as { project_id: string; boq_id: string; total: number; budget: number }[]
    const boqIdByProject = new Map(boqRows.map((r) => [r.project_id, r.boq_id]))
    const activeBoqIds = Array.from(boqIdByProject.values())
    // R67 E-06 (R-108): the BOQ-derived BUDGET rides the same read as the
    // value total -- unchanged reasoning, now inside the CTE above instead
    // of a second db.select().
    const valueByBoqMap = new Map(boqRows.map((r) => [r.boq_id, Number(r.total)]))
    const budgetByBoqMap = new Map(boqRows.map((r) => [r.boq_id, Math.round(Number(r.budget) * 100) / 100]))

    // R67 E-21 wrote a SECOND activity-log-percent query here, reading
    // project_id straight off the entries table. It was deleted on rebase in
    // favour of F-01's `progressByProject` below, which answers the same
    // question by joining construction_activities and scoping on the ACTIVITY's
    // org_id and project_id -- the authoritative parent of an entry. Two
    // queries for one number is how two screens start disagreeing, and this
    // lane's own E-21 note ("so the two screens cannot disagree") argued for
    // exactly one. Per D-11, main's is canonical.

    // R67 D-62: the second half of projectValue -- poMap is now built as part
    // of the R75 Part 5 consolidated query up near `ids`, alongside
    // revenueMap/expenseMap/budgetMap/taskMap/permitMap. Kept this comment's
    // pointer here since this is where a reader following `poMap`'s usage
    // below would first look for it.

    // R67 E-01 (R-007). The home dashboard's project row prints THREE things
    // the org payload did not carry: the activity-log percentage (small grey
    // secondary text under the value-weighted bar), whether spend has passed
    // the contract value, and how many permits expire inside 30 days. All
    // three are computed HERE, in the transaction this function already holds,
    // in two extra queries total -- never one round trip per project. A
    // per-project fan-out is the exact shape R43_MGR_01 removed from this
    // function (see the long note below), and re-adding it for a row's status
    // word would put the pool deadlock straight back.
    // R75 Part 5 step 2: activityRows (findMany) -> latestRows (DISTINCT ON,
    // scoped by activityRows' own ids -- a real dependency) used to be two
    // round trips, the second conditional on the first returning any rows.
    // Folded into ONE statement via LEFT JOIN LATERAL: for every activity,
    // pull its own single latest-by-entry_date progress entry (the
    // correlated-subquery equivalent of DISTINCT ON per activity, same
    // "no secondary tiebreaker" behavior on an exact entry_date tie the
    // original DISTINCT ON already had -- not a new source of
    // non-determinism). LEFT JOIN so an activity with zero entries still
    // produces a row (percent_complete/entry_date null), exactly like the
    // old code's percentByActivityId.get() returning undefined for one.
    const activityProgressRows = (await db.execute(sql`
      SELECT a.id AS activity_id, a.project_id, latest.percent_complete, latest.entry_date
      FROM compliance.construction_activities a
      LEFT JOIN LATERAL (
        SELECT percent_complete, entry_date
        FROM compliance.construction_work_progress_entries e
        WHERE e.activity_id = a.id
        ORDER BY e.entry_date DESC
        LIMIT 1
      ) latest ON true
      WHERE a.org_id = ${ctx.orgId} AND a.project_id = ANY(ARRAY[${projectIdsSql}])
    `)) as { activity_id: string; project_id: string; percent_complete: number | null; entry_date: string | Date | null }[]
    const percentsByProject = new Map<string, number[]>()
    /** R67 E-19: the latest recorded progress entry date per project, YYYY-MM-DD. */
    const lastProgressByProject = new Map<string, string>()
    for (const row of activityProgressRows) {
      // R67 E-19 (R-180): entry_date rides the SAME row as percent_complete,
      // unchanged reasoning -- lets the home screen say "no progress
      // recorded for 34 days" about a named project instead of a mood.
      const lastEntry = isoDay(row.entry_date)
      if (lastEntry) {
        const current = lastProgressByProject.get(row.project_id)
        if (!current || lastEntry > current) lastProgressByProject.set(row.project_id, lastEntry)
      }
      // Only activities that have actually been logged against contribute --
      // an activity nobody has touched is "not recorded", not "0% done", and
      // averaging a zero in for it would drag every real figure down.
      if (row.percent_complete === null) continue
      const list = percentsByProject.get(row.project_id) ?? []
      list.push(Number(row.percent_complete))
      percentsByProject.set(row.project_id, list)
    }

    // Permits are documents with category='permit' linked to a project -- the
    // same shape document-service.ts#listExpiringDocuments reads. R75 Part 5:
    // permitMap (and the permitFloor/permitCutoff window it depends on -- BOUNDED
    // AT BOTH ENDS, see the `permit` CTE's comment near `ids` above for the full
    // "always-on alarm is not a signal" rationale, unchanged) now rides the
    // consolidated query up near `ids`, alongside revenue/expense/tasks/budget/po.

    // R67 F-01: progress per project, ONE grouped query, in this transaction.
    // Identical semantics to getProjectDashboard's own progressPercent -- the
    // LATEST logged entry per activity (DISTINCT ON, entry_date DESC), then
    // averaged across the activities that have any entry at all (a daily-log
    // table must not weight every historical row equally, and an activity
    // nobody has logged against yet must not drag the average to zero). Same
    // ARRAY[...] construction as latestBoqPerProject above -- sql.join, not a
    // bound JS array; see that query's comment for why.
    const progressByProject = (await db.execute(sql`
      SELECT latest.project_id, avg(latest.percent_complete)::float AS progress_percent
      FROM (
        SELECT DISTINCT ON (e.activity_id) a.project_id, e.percent_complete
        FROM compliance.construction_work_progress_entries e
        JOIN compliance.construction_activities a ON a.id = e.activity_id
        WHERE a.org_id = ${ctx.orgId} AND a.project_id = ANY(ARRAY[${projectIdsSql}])
        ORDER BY e.activity_id, e.entry_date DESC
      ) latest
      GROUP BY latest.project_id
    `)) as { project_id: string; progress_percent: number }[]
    const progressMap = new Map(progressByProject.map((r) => [r.project_id, Number(r.progress_percent)]))

    // R39/R-51: null (not 0) when construction isn't enabled for this org, or
    // the project has no BOQ yet -- both real "not applicable yet" states,
    // never silently 0.
    //
    // R43_MGR_01 (2026-08-27, shared root cause with F_030/F_033's
    // "/api/v1/projexa/dashboard" timeouts): this used to call
    // earnedValueReport(ctx, p.id) once per project via Promise.all. Each
    // call opens its OWN withTenantContext() transaction, AND its internal
    // requireConstructionEnabled() opens a SECOND one on top of that -- so
    // an org with N active projects fired up to 2N *concurrent* nested
    // transactions, each requesting its own connection from tenant-
    // scoped.ts's pool (`max: 5`, ONE pool shared by every request on the
    // warm instance, confirmed in that file), on top of the ONE connection
    // this function's own outer withTenantContext already holds for its
    // entire duration. Any org with more than a handful of active projects
    // needs more simultaneous connections than the pool has, so the excess
    // transactions queue behind whichever got there first -- a stall whose
    // odds scale with concurrent project count, not a uniform latency tax.
    // That shape matches what R52's own probe measured directly: 19/20
    // sub-second responses and 1 hang of 21s+, never a consistent slowdown
    // across all of them (ruled out cold start for the same reason). #1389
    // already named "per-project BOQ reads" as one of getOrgDashboard's
    // sequential-await hot spots and fixed the per-round-trip latency
    // (region pin, sin1 -> bom1) but explicitly scoped out "connection
    // handling" as a separate, still-open problem -- this is that fix.
    //
    // Batched instead: ONE enablement check (not N), and the BOQ line items
    // + progress data for EVERY active project's BOQ fetched in at most two
    // more queries, all reusing the SAME already-open outer transaction --
    // zero additional pool connections for the data reads, versus up to 2N
    // before. The pure, already-exported computeEarnedValue() (construction-
    // reports-service.ts) is reused UNCHANGED, run once per BOQ in memory --
    // so the earned-value arithmetic, and therefore every figure this
    // produces, is byte-for-byte identical to calling earnedValueReport()
    // per project; only the round-trip/connection count changes. Wrapped in
    // try/catch, same as the old per-project version, so an unexpected
    // failure here still degrades to "no earned-value data" rather than
    // failing the whole dashboard.
    //
    // One narrow, deliberate behavior change: this reuses boqIdByProject
    // above, which only ever holds a NON-superseded BOQ (its own query
    // filters status != 'superseded', same as the "value" field a few lines
    // up). earnedValueReport()'s own `boqs.find(...) ?? boqs[0]` fallback
    // would still compute against an all-superseded project's newest BOQ;
    // this now reports null for that project instead -- like "value"
    // already does for the same project today. Consistent within this
    // function (a project with no active BOQ now shows null for BOTH
    // fields, not value=null alongside a stale earnedValue), at the cost of
    // that one pre-existing inconsistency for the rare project with zero
    // non-superseded BOQs. getProjectDashboard (single project, still calls
    // earnedValueReport() directly, untouched here) keeps the old fallback.
    const evByProject = new Map<string, { earnedValue: number; percentByValue: number; contractValue: number; earnedValuePrevWeek: number } | null>()
    try {
      if (activeBoqIds.length > 0 && constructionEnabled) {
        const allLineItems = await db.query.constructionBoqLineItems.findMany({
          where: inArray(constructionBoqLineItems.boqId, activeBoqIds),
          columns: { id: true, boqId: true, parentLineItemId: true, rate: true, amount: true, breakdownPercentage: true, itemCode: true },
        })

        // R-51: progress logged on a project's SUPERSEDED revisions carries onto
        // its active BOQ by item code. One extra read of the superseded BOQs
        // and their lines, on the transaction already open.
        const projectIdsWithBoq = [...boqIdByProject.keys()]
        const supersededBoqs = await db.query.constructionBoqs.findMany({
          where: and(inArray(constructionBoqs.projectId, projectIdsWithBoq), eq(constructionBoqs.status, "superseded")),
          columns: { id: true, projectId: true },
        })
        const supersededLines = supersededBoqs.length > 0
          ? await db.query.constructionBoqLineItems.findMany({
              where: inArray(constructionBoqLineItems.boqId, supersededBoqs.map((b) => b.id)),
              columns: { id: true, boqId: true, itemCode: true },
            })
          : []
        const projectOfBoq = new Map<string, string>(supersededBoqs.map((b) => [b.id, b.projectId]))

        const toRef = (i: { id: string; boqId: string; itemCode: string | null }): RevisionLineRef => ({ id: i.id, boqId: i.boqId, itemCode: i.itemCode ?? null })
        const progressLines = [...allLineItems.map(toRef), ...supersededLines.map(toRef)]
        // Same two reads as before (current window, then the "vs last week"
        // baseline closed at the baseline date) -- now keyed per source line,
        // folded per project below.
        const progressRows: ProgressSourceRow[] = await loadProgressSourceRows(db, progressLines)
        const progressRowsPrev: ProgressSourceRow[] = await loadProgressSourceRows(db, progressLines, baselineDate)

        const itemsByBoq = new Map<string, (EvLineItem & RevisionLineRef)[]>()
        for (const item of allLineItems) {
          const list = itemsByBoq.get(item.boqId) ?? []
          list.push({ ...item, itemCode: item.itemCode ?? null })
          itemsByBoq.set(item.boqId, list)
        }
        const boqsOfProject = (projectId: string): Set<string> => {
          const ids = new Set<string>()
          const active = boqIdByProject.get(projectId)
          if (active) ids.add(active)
          for (const [boqId, pid] of projectOfBoq) if (pid === projectId) ids.add(boqId)
          return ids
        }

        for (const [projectId, boqId] of boqIdByProject) {
          const items = itemsByBoq.get(boqId) ?? []
          const scope = boqsOfProject(projectId)
          const mine = progressRows.filter((r) => scope.has(r.boqId))
          const minePrev = progressRowsPrev.filter((r) => scope.has(r.boqId))
          const { qtyByItem, latestPercentByItem } = foldProgressAcrossRevisions(items, mine)
          const { qtyByItem: qtyByItemPrev, latestPercentByItem: latestPercentByItemPrev } = foldProgressAcrossRevisions(items, minePrev)
          const ev = computeEarnedValue(items, qtyByItem, latestPercentByItem)
          const evPrev = computeEarnedValue(items, qtyByItemPrev, latestPercentByItemPrev)
          evByProject.set(projectId, ev.contractValue > 0
            ? { earnedValue: ev.earnedValue, percentByValue: ev.percentByValue, contractValue: ev.contractValue, earnedValuePrevWeek: evPrev.earnedValue }
            : null)
        }
      }
    } catch {
      // Same fail-open contract the old per-project try/catch had --
      // construction disabled, or any other unexpected error, both leave
      // every project's earned value at its Map default (null via `?? null`
      // below), never a fabricated 0 and never a failed dashboard.
    }

    const projectSummaries: OrgDashboardProjectSummary[] = projectRows.map((p) => {
      const activeBoqId = boqIdByProject.get(p.id)
      const ev = evByProject.get(p.id) ?? null
      const expenses = expenseMap.get(p.id) ?? 0
      // R67 D-62: the same helper /dashboard/project uses. contractValue is
      // null (not 0) when the project has no BOQ at all yet -- a real "no
      // scope defined" state, distinct from a real BOQ worth zero.
      const money = resolveProjectMoney({
        enteredProjectValue: p.projectValue !== null ? Number(p.projectValue) : null,
        purchaseOrderTotal: poMap.get(p.id) ?? null,
        boqContractValue: activeBoqId ? (valueByBoqMap.get(activeBoqId) ?? 0) : null,
        earnedValue: ev?.earnedValue ?? null,
      })
      const tasks = taskMap.get(p.id)
      // Exactly what resolveProjectMoney derives as contractValue -- kept
      // under its own name here for spendOverValue below, which predates the
      // money model and reads more clearly against the BOQ-specific term.
      const value = money.contractValue
      return {
        id: p.id, name: p.name,
        revenue: revenueMap.get(p.id) ?? 0,
        expenses,
        spent: expenses,
        taskCount: tasks?.total ?? 0,
        delayedTaskCount: tasks?.delayed ?? 0,
        tasksDue: tasks?.due ?? 0,
        tasksLate: tasks?.delayed ?? 0,
        hasSchedule: (tasks?.withDueDate ?? 0) > 0,
        value,
        // Same "no BOQ at all" rule as `value` directly above -- one active
        // BOQ produces both figures or neither.
        budget: activeBoqId ? (budgetByBoqMap.get(activeBoqId) ?? 0) : null,
        // R67 E-23: null (not 0) when this project has no ERP budget rows at
        // all -- "no budget set" is what the launchpad must say, never "AED 0".
        // Distinct from `budget` above (BOQ-derived) -- see the type's own note.
        ledgerBudget: budgetMap.get(p.id) ?? null,
        // R67 F-01. 0 (not null) when nothing has been logged yet -- "no
        // progress recorded" IS zero percent complete, unlike earnedValue below
        // where "no BOQ" is a genuinely different state from "a BOQ worth zero".
        progressPercent: Math.round(progressMap.get(p.id) ?? 0),
        // R67 D-62: contractValue/projectValue/projectValueSource come from
        // resolveProjectMoney() now, one money model for the home and the
        // project dashboard.
        contractValue: money.contractValue,
        projectValue: money.projectValue,
        projectValueSource: money.projectValueSource,
        earnedValue: money.earnedValue,
        earnedValuePrevWeek: ev?.earnedValuePrevWeek ?? null,
        percentByValue: ev?.percentByValue ?? null,
        percentByActivity: averageLatestPercent(percentsByProject.get(p.id) ?? []),
        // A null contract value cannot be exceeded -- "we do not know the
        // contract value" must not read as "you are overspent".
        spendOverValue: value !== null && expenses > value,
        permitsExpiring30d: permitMap.get(p.id) ?? 0,
        // R67 E-19: null means NOTHING has ever been recorded -- a different
        // state from "recorded, but a long time ago", and the home screen says
        // each of them in its own words rather than treating both as stalled.
        lastProgressAt: lastProgressByProject.get(p.id) ?? null,
      }
    })

    // R67 E-06: the portfolio budget is the sum of the project budgets the
    // rows themselves show -- so the tile and the list state the same thing.
    // null when NOT ONE project has a BOQ; a project without one contributes
    // nothing rather than a zero that would drag the total into a lie.
    const projectsWithBoqBudget = projectSummaries.filter((p) => p.budget !== null)
    return {
      totalProjects: projectRows.length,
      totalBudget: projectsWithBoqBudget.length === 0
        ? null
        : Math.round(projectsWithBoqBudget.reduce((s, p) => s + (p.budget ?? 0), 0) * 100) / 100,
      // R67 D-02: null (never 0) when nothing matched at all -- the sum of the
      // SAME per-project `ledgerBudget` rows the launchpad renders, so the
      // total and the parts cannot disagree. totalLedgerBudgetLines/Sum are
      // accumulated while reading aggRows, up near `ids` (R75 Part 5) --
      // byte-for-byte the same reduce this used to do over budgetByProject.
      totalLedgerBudget: totalLedgerBudgetLines > 0 ? totalLedgerBudgetSum : null,
      totalRevenue: projectSummaries.reduce((s, p) => s + p.revenue, 0),
      totalExpenses: projectSummaries.reduce((s, p) => s + p.expenses, 0),
      projects: projectSummaries,
      dateRangeApplied,
    }
  }
}
