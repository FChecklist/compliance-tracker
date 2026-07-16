// VERIDIAN Review Framework Wave B (control/CONTROLLER.yaml
// REVIEW-FRAMEWORK-01, 2026-07-16): real gap -- crm-service.ts's
// crmLeads/crmOpportunities (Wave 41) never had a persistent company-level
// "account" record or a people-level "contact" record underneath them.
// Full-depth build per the Owner's standing no-MVP directive, sized for a
// 100-employee/500-project firm: search/filter + pagination (same
// PagedResult<T> shape crm-service.ts already established), owner
// reassignment, a real merge/dedup workflow, and the account-status ledger
// reuses the existing crm_stage_history table (entityType: 'account')
// rather than a fourth history table. Gated behind the same
// requireSalesEnabled() branch check as crm-service.ts, since accounts/
// contacts are the same CRM/Sales product surface, not a new module.
import { crmAccounts, crmContacts, crmStageHistory, crmLeads, crmOpportunities, clients } from "@/lib/db"
import { withTenantContext } from "@/lib/db/tenant-scoped"
import { eq, and, or, ilike, inArray, isNull, ne, sql } from "drizzle-orm"
import { ServiceError } from "./compliance-service"
import { requireSalesEnabled } from "./crm-enablement-service"
export { ServiceError }

export type CrmContext = { orgId: string; userId: string }
export type PagedResult<T> = { items: T[]; total: number; page: number; pageSize: number }

// ─── Pure helpers (no DB access -- unit-testable directly, same convention
// as task-service.ts's validateChainDepth/isTaskOverdue and
// approval-workflow-service.ts's isSelfApproval) ───────────────────────────

const LEGAL_SUFFIXES = [
  "private limited", "pvt ltd", "pvt. ltd.", "pvt ltd.", "limited", "ltd", "ltd.",
  "llp", "llc", "inc", "inc.", "incorporated", "corporation", "corp", "corp.",
  "co", "co.", "company", "gmbh", "plc",
]

/**
 * Normalizes a company name for fuzzy duplicate matching: lowercases, strips
 * legal-entity suffixes (Pvt Ltd/LLC/Inc/...), collapses punctuation and
 * whitespace. "Acme Retail Pvt. Ltd." and "ACME RETAIL PRIVATE LIMITED"
 * normalize to the same string.
 */
export function normalizeAccountName(name: string): string {
  let n = (name ?? "").toLowerCase().trim()
  n = n.replace(/[.,'"()]/g, " ")
  n = n.replace(/[-&/]/g, " ")
  n = n.replace(/\s+/g, " ").trim()
  for (const suffix of LEGAL_SUFFIXES) {
    const re = new RegExp(`\\b${suffix.replace(/\./g, "\\.")}\\b`, "g")
    n = n.replace(re, " ")
  }
  return n.replace(/\s+/g, " ").trim()
}

/** Extracts the registrable domain from a website URL/string for matching ("https://www.acme.com/about" -> "acme.com"). Returns null for empty/unparseable input. */
export function extractDomain(website: string | null | undefined): string | null {
  if (!website?.trim()) return null
  let value = website.trim().toLowerCase()
  if (!/^https?:\/\//.test(value)) value = `https://${value}`
  try {
    const host = new URL(value).hostname.replace(/^www\./, "")
    return host || null
  } catch {
    return null
  }
}

/**
 * Duplicate-candidate score (0-100) between two accounts, combining exact
 * normalized-name match, substring containment, and website-domain match.
 * Used by findDuplicateAccountCandidates below -- kept pure/testable rather
 * than embedding the scoring logic inline in a DB-querying function.
 */
export function scoreAccountDuplicate(
  a: { name: string; website?: string | null },
  b: { name: string; website?: string | null }
): number {
  const domainA = extractDomain(a.website)
  const domainB = extractDomain(b.website)
  if (domainA && domainB && domainA === domainB) return 100

  const normA = normalizeAccountName(a.name)
  const normB = normalizeAccountName(b.name)
  if (!normA || !normB) return 0
  if (normA === normB) return 95

  if (normA.length >= 4 && normB.length >= 4 && (normA.includes(normB) || normB.includes(normA))) {
    return 70
  }
  return 0
}

/** Contacts are considered account-scoped duplicates when email matches (case-insensitive) -- the one reliable identity signal for a person, name matching alone is too noisy (many "Rahul Sharma"s exist). */
export function isDuplicateContact(a: { email?: string | null }, b: { email?: string | null }): boolean {
  if (!a.email?.trim() || !b.email?.trim()) return false
  return a.email.trim().toLowerCase() === b.email.trim().toLowerCase()
}

// ─── Accounts CRUD ─────────────────────────────────────────────────────────

export async function listAccounts(ctx: { orgId: string }) {
  await requireSalesEnabled(ctx.orgId)
  return withTenantContext({ orgId: ctx.orgId }, (db) =>
    db.query.crmAccounts.findMany({ where: eq(crmAccounts.orgId, ctx.orgId), orderBy: (t, { desc }) => desc(t.createdAt) })
  )
}

export type ListAccountsOptions = {
  search?: string
  status?: string
  ownerId?: string
  industry?: string
  companyId?: string
  page?: number
  pageSize?: number
}

// A 500-project/100-employee firm's account book realistically runs into
// the thousands -- "fetch everything, paginate client-side" was never going
// to hold up, same rationale as crm-service.ts's listLeadsPaged.
export async function listAccountsPaged(ctx: { orgId: string }, opts: ListAccountsOptions = {}): Promise<PagedResult<typeof crmAccounts.$inferSelect>> {
  await requireSalesEnabled(ctx.orgId)
  const page = Math.max(1, opts.page ?? 1)
  const pageSize = Math.min(200, Math.max(1, opts.pageSize ?? 25))
  return withTenantContext({ orgId: ctx.orgId }, async (db) => {
    const conditions = [eq(crmAccounts.orgId, ctx.orgId)]
    if (opts.status) conditions.push(eq(crmAccounts.status, opts.status as typeof crmAccounts.$inferSelect.status))
    if (opts.ownerId) conditions.push(eq(crmAccounts.ownerId, opts.ownerId))
    if (opts.industry) conditions.push(eq(crmAccounts.industry, opts.industry))
    if (opts.companyId) conditions.push(eq(crmAccounts.companyId, opts.companyId))
    if (opts.search?.trim()) {
      const term = `%${opts.search.trim()}%`
      conditions.push(or(ilike(crmAccounts.name, term), ilike(crmAccounts.website, term), ilike(crmAccounts.industry, term))!)
    }
    const where = and(...conditions)

    const [items, totalRows] = await Promise.all([
      db.query.crmAccounts.findMany({ where, orderBy: (t, { desc }) => desc(t.createdAt), limit: pageSize, offset: (page - 1) * pageSize }),
      db.select({ count: sql<number>`count(*)` }).from(crmAccounts).where(where),
    ])
    return { items, total: Number(totalRows[0]?.count ?? 0), page, pageSize }
  })
}

/** Account detail -- includes its contacts (drizzle relational `with`, same pattern as erp-selling-service.ts's getCustomerOverview). */
export async function getAccountById(ctx: { orgId: string }, accountId: string) {
  await requireSalesEnabled(ctx.orgId)
  return withTenantContext({ orgId: ctx.orgId }, async (db) => {
    const account = await db.query.crmAccounts.findFirst({
      where: and(eq(crmAccounts.id, accountId), eq(crmAccounts.orgId, ctx.orgId)),
      with: { contacts: true },
    })
    if (!account) throw new ServiceError("Account not found", 404)
    const [leads, opportunities] = await Promise.all([
      db.query.crmLeads.findMany({ where: and(eq(crmLeads.orgId, ctx.orgId), eq(crmLeads.accountId, accountId)), orderBy: (t, { desc }) => desc(t.createdAt) }),
      db.query.crmOpportunities.findMany({ where: and(eq(crmOpportunities.orgId, ctx.orgId), eq(crmOpportunities.accountId, accountId)), orderBy: (t, { desc }) => desc(t.createdAt) }),
    ])
    return { ...account, leads, opportunities }
  })
}

export type AccountInput = {
  name: string
  industry?: string
  employeeCountRange?: string
  website?: string
  phone?: string
  addressLine1?: string
  addressLine2?: string
  city?: string
  state?: string
  postalCode?: string
  country?: string
  ownerId?: string
  companyId?: string
  parentAccountId?: string
  nextActionDate?: string
  nextActionNote?: string
  notes?: string
}

export async function createAccount(ctx: CrmContext, input: AccountInput) {
  await requireSalesEnabled(ctx.orgId)
  const name = input.name?.trim()
  if (!name) throw new ServiceError("name is required", 400)

  return withTenantContext({ orgId: ctx.orgId, userId: ctx.userId }, async (db) => {
    const [account] = await db.insert(crmAccounts).values({
      orgId: ctx.orgId, name,
      industry: input.industry || null, employeeCountRange: input.employeeCountRange || null,
      website: input.website || null, phone: input.phone || null,
      addressLine1: input.addressLine1 || null, addressLine2: input.addressLine2 || null,
      city: input.city || null, state: input.state || null, postalCode: input.postalCode || null, country: input.country || null,
      ownerId: input.ownerId || null, companyId: input.companyId || null, parentAccountId: input.parentAccountId || null,
      nextActionDate: input.nextActionDate || null, nextActionNote: input.nextActionNote || null, notes: input.notes || null,
      createdById: ctx.userId,
    }).returning()
    // Opening entry in the shared stage ledger -- same discipline
    // crm-service.ts's createLead/createOpportunity already established.
    await db.insert(crmStageHistory).values({ orgId: ctx.orgId, entityType: "account", entityId: account.id, fromStage: null, toStage: account.status, changedById: ctx.userId })
    return account
  })
}

export async function updateAccount(
  ctx: CrmContext,
  accountId: string,
  patch: Partial<AccountInput & { status: string }>,
  stageChangeNote?: string
) {
  await requireSalesEnabled(ctx.orgId)
  return withTenantContext({ orgId: ctx.orgId, userId: ctx.userId }, async (db) => {
    const existing = await db.query.crmAccounts.findFirst({ where: and(eq(crmAccounts.id, accountId), eq(crmAccounts.orgId, ctx.orgId)) })
    if (!existing) throw new ServiceError("Account not found", 404)
    if (existing.mergedIntoAccountId) throw new ServiceError("This account was merged into another account and is read-only", 400)

    const { status, ...rest } = patch
    const [updated] = await db.update(crmAccounts)
      .set({ ...rest, ...(status ? { status: status as typeof crmAccounts.$inferSelect.status } : {}), updatedAt: new Date() })
      .where(eq(crmAccounts.id, accountId)).returning()
    if (status && status !== existing.status) {
      await db.insert(crmStageHistory).values({
        orgId: ctx.orgId, entityType: "account", entityId: accountId, fromStage: existing.status, toStage: status, note: stageChangeNote ?? null, changedById: ctx.userId,
      })
    }
    return updated
  })
}

// Sales manager redistributing a departed/on-leave rep's book across
// hundreds of accounts -- same rationale as crm-service.ts's
// bulkReassignLeads/bulkReassignOpportunities.
export async function bulkReassignAccounts(ctx: CrmContext, accountIds: string[], ownerId: string | null) {
  await requireSalesEnabled(ctx.orgId)
  if (!accountIds?.length) throw new ServiceError("accountIds is required", 400)
  return withTenantContext({ orgId: ctx.orgId, userId: ctx.userId }, async (db) => {
    const updated = await db.update(crmAccounts).set({ ownerId, updatedAt: new Date() })
      .where(and(eq(crmAccounts.orgId, ctx.orgId), inArray(crmAccounts.id, accountIds))).returning()
    return updated
  })
}

export async function listAccountStageHistory(ctx: { orgId: string }, accountId: string) {
  await requireSalesEnabled(ctx.orgId)
  return withTenantContext({ orgId: ctx.orgId }, (db) =>
    db.query.crmStageHistory.findMany({
      where: and(eq(crmStageHistory.orgId, ctx.orgId), eq(crmStageHistory.entityType, "account"), eq(crmStageHistory.entityId, accountId)),
      orderBy: (t, { desc }) => desc(t.changedAt),
    })
  )
}

// Closes the loop into the existing Wave-1 clients table, same shape as
// crm-service.ts's convertLeadToClient.
export async function convertAccountToClient(ctx: CrmContext, accountId: string) {
  await requireSalesEnabled(ctx.orgId)
  return withTenantContext({ orgId: ctx.orgId, userId: ctx.userId }, async (db) => {
    const account = await db.query.crmAccounts.findFirst({ where: and(eq(crmAccounts.id, accountId), eq(crmAccounts.orgId, ctx.orgId)) })
    if (!account) throw new ServiceError("Account not found", 404)
    if (account.clientId) throw new ServiceError("This account has already been converted to a client", 400)

    const [client] = await db.insert(clients).values({ orgId: ctx.orgId, name: account.name }).returning()
    const [updated] = await db.update(crmAccounts)
      .set({ status: "active", clientId: client.id, updatedAt: new Date() })
      .where(eq(crmAccounts.id, accountId)).returning()
    if (account.status !== "active") {
      await db.insert(crmStageHistory).values({ orgId: ctx.orgId, entityType: "account", entityId: accountId, fromStage: account.status, toStage: "active", note: "Converted to client", changedById: ctx.userId })
    }
    return { account: updated, client }
  })
}

// ─── Merge / dedup ──────────────────────────────────────────────────────────

/**
 * Scans this org's existing accounts for likely duplicates of the given
 * name/website, using the pure scoreAccountDuplicate() above. Meant to be
 * called before createAccount() (a "did you mean an existing account?"
 * check in the UI) and standalone from any account detail page. Threshold
 * of 60 excludes weak substring-only matches on very short names.
 */
export async function findDuplicateAccountCandidates(ctx: { orgId: string }, name: string, website?: string) {
  await requireSalesEnabled(ctx.orgId)
  if (!name?.trim()) throw new ServiceError("name is required", 400)
  return withTenantContext({ orgId: ctx.orgId }, async (db) => {
    const candidates = await db.query.crmAccounts.findMany({
      where: and(eq(crmAccounts.orgId, ctx.orgId), isNull(crmAccounts.mergedIntoAccountId)),
    })
    return candidates
      .map((c) => ({ account: c, score: scoreAccountDuplicate({ name, website }, c) }))
      .filter((c) => c.score >= 60)
      .sort((a, b) => b.score - a.score)
      .slice(0, 10)
  })
}

/**
 * Merges `mergedAccountId` into `survivingAccountId`: every crm_contacts/
 * crm_leads/crm_opportunities row pointing at the loser is repointed to the
 * survivor, the loser is marked mergedIntoAccountId + status 'inactive'
 * (never hard-deleted -- preserves the audit trail per this table's own
 * mergedIntoAccountId column comment in schema.ts), and both sides get a
 * crm_stage_history entry recording the merge.
 */
export async function mergeAccounts(ctx: CrmContext, survivingAccountId: string, mergedAccountId: string) {
  await requireSalesEnabled(ctx.orgId)
  if (survivingAccountId === mergedAccountId) throw new ServiceError("Cannot merge an account into itself", 400)

  return withTenantContext({ orgId: ctx.orgId, userId: ctx.userId }, async (db) => {
    const [survivor, loser] = await Promise.all([
      db.query.crmAccounts.findFirst({ where: and(eq(crmAccounts.id, survivingAccountId), eq(crmAccounts.orgId, ctx.orgId)) }),
      db.query.crmAccounts.findFirst({ where: and(eq(crmAccounts.id, mergedAccountId), eq(crmAccounts.orgId, ctx.orgId)) }),
    ])
    if (!survivor) throw new ServiceError("Surviving account not found", 404)
    if (!loser) throw new ServiceError("Account to merge not found", 404)
    if (loser.mergedIntoAccountId) throw new ServiceError("That account has already been merged into another account", 400)
    if (survivor.mergedIntoAccountId) throw new ServiceError("Cannot merge into an account that was itself merged away", 400)

    await Promise.all([
      db.update(crmContacts).set({ accountId: survivingAccountId, updatedAt: new Date() }).where(and(eq(crmContacts.orgId, ctx.orgId), eq(crmContacts.accountId, mergedAccountId))),
      db.update(crmLeads).set({ accountId: survivingAccountId, updatedAt: new Date() }).where(and(eq(crmLeads.orgId, ctx.orgId), eq(crmLeads.accountId, mergedAccountId))),
      db.update(crmOpportunities).set({ accountId: survivingAccountId, updatedAt: new Date() }).where(and(eq(crmOpportunities.orgId, ctx.orgId), eq(crmOpportunities.accountId, mergedAccountId))),
    ])

    const [updatedLoser] = await db.update(crmAccounts)
      .set({ mergedIntoAccountId: survivingAccountId, status: "inactive", updatedAt: new Date() })
      .where(eq(crmAccounts.id, mergedAccountId)).returning()

    await db.insert(crmStageHistory).values([
      { orgId: ctx.orgId, entityType: "account", entityId: mergedAccountId, fromStage: loser.status, toStage: "inactive", note: `Merged into account ${survivingAccountId}`, changedById: ctx.userId },
      { orgId: ctx.orgId, entityType: "account", entityId: survivingAccountId, fromStage: survivor.status, toStage: survivor.status, note: `Absorbed account ${mergedAccountId} (merge)`, changedById: ctx.userId },
    ])

    const mergedSurvivor = await db.query.crmAccounts.findFirst({ where: eq(crmAccounts.id, survivingAccountId), with: { contacts: true } })
    return { survivor: mergedSurvivor, mergedAccount: updatedLoser }
  })
}

// ─── Contacts CRUD (nested under an account) ───────────────────────────────

export async function listContactsForAccount(ctx: { orgId: string }, accountId: string) {
  await requireSalesEnabled(ctx.orgId)
  return withTenantContext({ orgId: ctx.orgId }, (db) =>
    db.query.crmContacts.findMany({
      where: and(eq(crmContacts.orgId, ctx.orgId), eq(crmContacts.accountId, accountId)),
      orderBy: (t, { desc }) => desc(t.isPrimary),
    })
  )
}

export type ContactInput = {
  firstName: string
  lastName?: string
  title?: string
  email?: string
  phone?: string
  mobilePhone?: string
  role?: string
  isPrimary?: boolean
  isDecisionMaker?: boolean
  notes?: string
}

export async function createContact(ctx: CrmContext, accountId: string, input: ContactInput) {
  await requireSalesEnabled(ctx.orgId)
  const firstName = input.firstName?.trim()
  if (!firstName) throw new ServiceError("firstName is required", 400)

  return withTenantContext({ orgId: ctx.orgId, userId: ctx.userId }, async (db) => {
    const account = await db.query.crmAccounts.findFirst({ where: and(eq(crmAccounts.id, accountId), eq(crmAccounts.orgId, ctx.orgId)) })
    if (!account) throw new ServiceError("Account not found", 404)

    // Only one primary contact per account -- demoting the previous one
    // rather than allowing two, same "one truth" discipline the rest of
    // this codebase applies to primary/default flags (see
    // erp_addresses.isPrimary's own per-entity uniqueness expectation).
    if (input.isPrimary) {
      await db.update(crmContacts).set({ isPrimary: false, updatedAt: new Date() }).where(and(eq(crmContacts.orgId, ctx.orgId), eq(crmContacts.accountId, accountId)))
    }

    const [contact] = await db.insert(crmContacts).values({
      orgId: ctx.orgId, accountId, firstName, lastName: input.lastName || null, title: input.title || null,
      email: input.email || null, phone: input.phone || null, mobilePhone: input.mobilePhone || null,
      role: input.role || null, isPrimary: !!input.isPrimary, isDecisionMaker: !!input.isDecisionMaker,
      notes: input.notes || null, createdById: ctx.userId,
    }).returning()
    return contact
  })
}

export async function updateContact(ctx: CrmContext, contactId: string, patch: Partial<ContactInput & { status: string }>) {
  await requireSalesEnabled(ctx.orgId)
  return withTenantContext({ orgId: ctx.orgId, userId: ctx.userId }, async (db) => {
    const existing = await db.query.crmContacts.findFirst({ where: and(eq(crmContacts.id, contactId), eq(crmContacts.orgId, ctx.orgId)) })
    if (!existing) throw new ServiceError("Contact not found", 404)

    if (patch.isPrimary) {
      await db.update(crmContacts).set({ isPrimary: false, updatedAt: new Date() })
        .where(and(eq(crmContacts.orgId, ctx.orgId), eq(crmContacts.accountId, existing.accountId), ne(crmContacts.id, contactId)))
    }

    const [updated] = await db.update(crmContacts).set({ ...patch, updatedAt: new Date() }).where(eq(crmContacts.id, contactId)).returning()
    return updated
  })
}
