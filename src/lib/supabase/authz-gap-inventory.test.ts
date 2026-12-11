/// <reference types="bun-types" />
// R75 Phase 2 (Z2-06): the authz-gap CI drift guard.
//
// THE FAULT THIS CLOSES: R74 measured 460 of 831 mutating routes with no
// role gate; nothing on this side of the codebase could ever TELL you that
// number again except re-reading 1172 files by hand (this file's own
// PROJEXA sibling, src/lib/authz/api-write-policy.test.ts, closed the exact
// same fault there in 2026-08 -- see its header). This test regenerates the
// mutating-route inventory from the real filesystem on every run (readdirSync,
// not a shell glob -- a PowerShell path with unescaped [brackets] is a
// wildcard that silently matches nothing, the exact bug that once produced a
// confidently wrong route count in this codebase's history) and asserts, in
// BOTH directions:
//   1. every mutating route is EITHER protected (calls requireRole /
//      requireRoleOrScope / requireReportsReadAccess) OR explicitly present
//      in one of the two tracked lists below, with a reason -- a brand-new
//      route added with no gate and no tracked reason fails this test
//      immediately, the day it's added, not the next time someone audits by
//      hand.
//   2. every entry in EXEMPT_ROUTES and KNOWN_OPEN_GAPS still corresponds to
//      a real, currently-unprotected mutating route -- a stale entry left
//      behind after a route is fixed or deleted fails too, so the lists
//      never silently drift out of sync with reality.
//
// EXEMPT_ROUTES (107 routes, R75 Phase 2's full audit, 2026-09-05): genuinely
// NOT an authz gap -- protected by a different real mechanism the text
// search for the three named functions can't see (an inline role check, a
// requirePermissionForUser()/requireAdmin() wrapper, a per-resource guest/
// vendor-portal token validated against the DB, a cron/webhook shared-secret
// header, or intentional public-by-design with no auth at all).
//
// KNOWN_OPEN_GAPS (163 routes, MEDIUM/LOW severity per R75 Phase 2's own
// rubric): REAL, currently open authz gaps, not exempted, not fixed in this
// phase -- Phase 2's scope was CRITICAL+HIGH only (see the two fix commits
// on this branch). This list exists so the drift guard can be green TODAY
// without pretending these are closed: it fails if a listed gap's route
// disappears without the list being updated (so "fixed at last" is a
// visible, deliberate diff, not a silent shrink), and it fails if the count
// of genuinely open, untracked gaps ever grows past what's listed here.
// Closing these is out of this phase's stated scope (Z2-04 named
// CRITICAL/HIGH only) -- tracked here for whichever phase takes them next.
import { describe, test, expect } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"
import { join, sep } from "node:path"

const API_ROOT = join(import.meta.dir, "..", "..", "app", "api")
const MUTATING_VERBS = ["POST", "PUT", "PATCH", "DELETE"] as const
const GUARD_CALLS = ["requireRole(", "requireRoleOrScope(", "requireReportsReadAccess("]

type RouteInfo = { path: string; verbs: string[]; protected: boolean }

function walkRouteFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) walkRouteFiles(full, out)
    else if (entry.name === "route.ts" || entry.name === "route.tsx") out.push(full)
  }
  return out
}

function routesOnDisk(): RouteInfo[] {
  return walkRouteFiles(API_ROOT).map((file) => {
    // Relative path in the same "src/app/api/..." form the audit and the
    // fix commits both use, so EXEMPT_ROUTES/KNOWN_OPEN_GAPS entries match
    // by exact string equality in both directions.
    const idx = file.indexOf(join("src", "app", "api"))
    const rel = idx >= 0 ? file.slice(idx).split(sep).join("/") : file
    const source = readFileSync(file, "utf8")
    const verbs = MUTATING_VERBS.filter(
      (v) =>
        new RegExp(`export\\s+(async\\s+)?function\\s+${v}\\b`).test(source) ||
        new RegExp(`export\\s+const\\s+${v}\\s*=`).test(source)
    )
    const isProtected = GUARD_CALLS.some((g) => source.includes(g))
    return { path: rel, verbs, protected: isProtected }
  })
}

const EXEMPT_ROUTES: Array<{ path: string; category: string; reason: string }> = [
  {"path":"src/app/api/auth/sso/[orgSlug]/acs/route.ts","category":"PUBLIC_BY_DESIGN","reason":"SAML ACS endpoint that validates an IdP-signed assertion and establishes a session via a magic link."},
  {"path":"src/app/api/billing/invoices/generate/route.ts","category":"STALE","reason":"Generates a billing invoice for the caller's org; already gated to admin/manager via an inline role check, not requireRole()."},
  {"path":"src/app/api/client-portal/[token]/deliverables/[deliverableId]/submit/route.ts","category":"TOKEN_SCOPED","reason":"Client marks a portal deliverable as submitted, authenticated by a DB-validated per-client portal token."},
  {"path":"src/app/api/client-portal/[token]/documents/route.ts","category":"TOKEN_SCOPED","reason":"Client uploads a document through the portal, authenticated by a DB-validated per-client portal token."},
  {"path":"src/app/api/ai/team/log-usage/route.ts","category":"INTERNAL_SECRET","reason":"POST logs AI-team token usage from an external automation script, authenticated via a validated shared-secret header rather than a user session."},
  {"path":"src/app/api/auth/failure-event/route.ts","category":"PUBLIC_BY_DESIGN","reason":"POST records a failed login attempt for anomaly detection; intentionally an anonymous pre-auth endpoint with a generic response."},
  {"path":"src/app/api/auth/passcode-login/route.ts","category":"PUBLIC_BY_DESIGN","reason":"POST verifies an email+passcode login and returns a one-time Supabase magic-link action_link to establish the session; intentionally a public pre-auth login route."},
  {"path":"src/app/api/crm/pipeline/stages/route.ts","category":"STALE","reason":"Creates a CRM pipeline stage; actually gated by requirePermissionForUser('crm.pipeline_stages.manage'), a mechanism the grep didn't recognize."},
  {"path":"src/app/api/crm/pipeline/stages/[id]/route.ts","category":"STALE","reason":"Updates/deletes a CRM pipeline stage; both methods are actually gated by requirePermissionForUser('crm.pipeline_stages.manage')."},
  {"path":"src/app/api/contact/draft/route.ts","category":"PUBLIC_BY_DESIGN","reason":"Public unauthenticated autosave beacon for an in-progress marketing-site contact form draft."},
  {"path":"src/app/api/contact/submit/route.ts","category":"PUBLIC_BY_DESIGN","reason":"Public unauthenticated final-submit endpoint for the marketing-site contact form."},
  {"path":"src/app/api/erp/cost-centers/route.ts","category":"STALE","reason":"Creates a cost center, already gated to at least the role configured for erp.cost_centers.create via requirePermissionForUser (a requireRole wrapper)."},
  {"path":"src/app/api/erp/fixed-assets/route.ts","category":"STALE","reason":"Creates a fixed asset; already remediated to require at least the configured erp.fixed_assets.create role."},
  {"path":"src/app/api/erp/fixed-assets/categories/route.ts","category":"STALE","reason":"Creates a fixed-asset category (GL account mapping); already remediated to require manager rank."},
  {"path":"src/app/api/erp/fixed-assets/categories/[id]/route.ts","category":"STALE","reason":"Updates a fixed-asset category's GL mapping; already remediated to require manager rank."},
  {"path":"src/app/api/erp/fixed-assets/depreciation-runs/route.ts","category":"STALE","reason":"Runs a batch depreciation posting across fixed assets; already remediated to require manager rank."},
  {"path":"src/app/api/erp/fixed-assets/[id]/route.ts","category":"STALE","reason":"Updates a fixed asset record; already remediated to require at least member rank."},
  {"path":"src/app/api/erp/fixed-assets/[id]/movements/route.ts","category":"STALE","reason":"Logs a fixed-asset location/custodian movement; already remediated to require member rank."},
  {"path":"src/app/api/erp/fixed-assets/[id]/submit/route.ts","category":"STALE","reason":"Capitalizes/submits a fixed asset (posts its acquisition entry to the GL); already remediated to require manager rank."},
  {"path":"src/app/api/erp/inventory/abc-classification/route.ts","category":"STALE","reason":"Recomputes ABC inventory classification for the org; already gated to at least member rank."},
  {"path":"src/app/api/erp/inventory/cycle-count-lines/[id]/count/route.ts","category":"STALE","reason":"Records a physical cycle-count result for an inventory line; already gated to at least member rank."},
  {"path":"src/app/api/erp/inventory/cycle-count-plans/route.ts","category":"STALE","reason":"Creates a cycle-count plan for the org's inventory; already gated to at least member rank."},
  {"path":"src/app/api/erp/inventory/issues/route.ts","category":"STALE","reason":"Records a stock issue (inventory outflow) for the org; already gated to at least member rank."},
  {"path":"src/app/api/erp/inventory/receipts/route.ts","category":"STALE","reason":"Records a stock receipt (inventory inflow) for the org; already gated to at least member rank."},
  {"path":"src/app/api/erp/inventory/reorder-levels/route.ts","category":"STALE","reason":"Sets a reorder level for an inventory item/warehouse; already gated to at least member rank."},
  {"path":"src/app/api/erp/accounts/route.ts","category":"STALE","reason":"Creates a new Chart-of-Accounts GL account for the org; already gated at manager rank via requirePermissionForUser (a requireRole wrapper), not a real gap."},
  {"path":"src/app/api/erp/buying/goods-receipts/route.ts","category":"STALE","reason":"Creates a draft purchase (goods) receipt for the org; already gated at member rank via requirePermissionForUser, not a real gap."},
  {"path":"src/app/api/erp/buying/goods-receipts/[id]/landed-costs/route.ts","category":"STALE","reason":"Creates a landed-cost voucher against a goods receipt, affecting inventory valuation; already gated at manager rank via requirePermissionForUser, not a real gap."},
  {"path":"src/app/api/erp/buying/goods-receipts/[id]/submit/route.ts","category":"STALE","reason":"Submits/posts a goods receipt, moving real FIFO inventory and updating the linked PO's status; already gated at manager rank via requirePermissionForUser, not a real gap."},
  {"path":"src/app/api/erp/buying/purchase-orders/route.ts","category":"STALE","reason":"Creates a draft purchase order for the org; already gated at member rank via requirePermissionForUser, not a real gap."},
  {"path":"src/app/api/erp/cash-vouchers/route.ts","category":"STALE","reason":"Creates and immediately posts a cash voucher to the GL (moves money, fires a webhook); already gated at manager rank via requirePermissionForUser, not a real gap."},
  {"path":"src/app/api/internal/escalations-report/run/route.ts","category":"INTERNAL_SECRET","reason":"Cron-triggered generator for the Escalations report, no persistence, POST just delegates to GET."},
  {"path":"src/app/api/internal/exchange-rate-refresh/run/route.ts","category":"INTERNAL_SECRET","reason":"Cron job that refreshes live FX rates for every org with a base currency configured."},
  {"path":"src/app/api/internal/fm-ppm/generate-occurrences/run/route.ts","category":"INTERNAL_SECRET","reason":"Cron job generating due PPM (planned preventive maintenance) occurrences across all orgs."},
  {"path":"src/app/api/internal/idle-ai-capacity/run/route.ts","category":"INTERNAL_SECRET","reason":"Quarterly cron report identifying unused provisioned AI model capacity."},
  {"path":"src/app/api/internal/instruction-audit/run/route.ts","category":"INTERNAL_SECRET","reason":"Cron job running the instruction-mismatch audit."},
  {"path":"src/app/api/internal/l2-phrase-promotion/run/route.ts","category":"INTERNAL_SECRET","reason":"Nightly-only cron job running the L2 phrase-promotion batch analysis."},
  {"path":"src/app/api/internal/loops/run/route.ts","category":"INTERNAL_SECRET","reason":"Cron entry point running all active self-improvement audit loops plus several piggybacked maintenance jobs (cache purge, cost-anomaly audit, memory projection)."},
  {"path":"src/app/api/internal/metric-alerts/run/route.ts","category":"INTERNAL_SECRET","reason":"Cron job evaluating metric alert rules, ticket SLA/escalation breaches, task overdue detection and reprioritization, and cost ceiling breaches."},
  {"path":"src/app/api/internal/ops-task-sync/route.ts","category":"INTERNAL_SECRET","reason":"Server-to-server bridge endpoint where the ops (Hetzner) box posts autonomous coding-task checkpoint state to be upserted into opsDevTasks."},
  {"path":"src/app/api/internal/orchestra-log-purge/run/route.ts","category":"INTERNAL_SECRET","reason":"Cron job purging expired orchestra execution log payloads past a retention window."},
  {"path":"src/app/api/internal/pipeline-stuck-deal-digest/run/route.ts","category":"INTERNAL_SECRET","reason":"Cron job sending a digest notification for sales deals stuck in a pipeline stage too long."},
  {"path":"src/app/api/internal/recommendations-report/run/route.ts","category":"INTERNAL_SECRET","reason":"Cron-triggered generator for the Recommendations report, no persistence layer."},
  {"path":"src/app/api/internal/report-schedules/run/route.ts","category":"INTERNAL_SECRET","reason":"Daily cron job that fires any report_schedules rows whose cadence is due."},
  {"path":"src/app/api/internal/risk-trends-report/run/route.ts","category":"INTERNAL_SECRET","reason":"Cron-triggered generator for the Risk-Trends report over a 7-day window."},
  {"path":"src/app/api/internal/role-quality-regression/run/route.ts","category":"INTERNAL_SECRET","reason":"Cron job running per-role AI model quality regression checks and persisting results."},
  {"path":"src/app/api/internal/routing-accuracy-report/run/route.ts","category":"INTERNAL_SECRET","reason":"Weekly cron job generating the AI Orchestra routing-accuracy report."},
  {"path":"src/app/api/internal/secrets-audit/run/route.ts","category":"INTERNAL_SECRET","reason":"Cron job auditing that required production env vars/secrets are actually set, logging/erroring if any are missing."},
  {"path":"src/app/api/internal/task-nudge-digest/run/route.ts","category":"INTERNAL_SECRET","reason":"Cron job sending a batched digest nudging users toward incomplete tasks."},
  {"path":"src/app/api/internal/the-firm/deadline-digest/run/route.ts","category":"INTERNAL_SECRET","reason":"Cron job computing upcoming compliance/tax-case/engagement deadlines across all THE FIRM-enabled orgs."},
  {"path":"src/app/api/internal/the-firm/recur-engagements/run/route.ts","category":"INTERNAL_SECRET","reason":"Cron job cloning recurring engagements whose next occurrence date has arrived, across all THE FIRM-enabled orgs."},
  {"path":"src/app/api/internal/ai-performance-report/run/route.ts","category":"INTERNAL_SECRET","reason":"Cron-triggered daily AI performance report generator, gated by CRON_SECRET bearer check."},
  {"path":"src/app/api/internal/ai-reduction-snapshot/run/route.ts","category":"INTERNAL_SECRET","reason":"Cron-triggered monthly AI-reduction usage snapshot, gated by CRON_SECRET bearer check."},
  {"path":"src/app/api/internal/audit-cadence/run/route.ts","category":"INTERNAL_SECRET","reason":"Cron-triggered daily L2/L4 audit-cadence compliance scan, gated by CRON_SECRET bearer check."},
  {"path":"src/app/api/internal/capability-audit/run/route.ts","category":"INTERNAL_SECRET","reason":"Cron-triggered sweep that LLM-audits due task_capabilities rows, gated by CRON_SECRET bearer check."},
  {"path":"src/app/api/internal/cost-anomalies/run/route.ts","category":"INTERNAL_SECRET","reason":"Cron-triggered daily AI cost-anomaly detection report, gated by CRON_SECRET bearer check."},
  {"path":"src/app/api/internal/crm-data-integrity/run/route.ts","category":"INTERNAL_SECRET","reason":"Cron-triggered weekly CRM orphaned-lead-reference integrity check across all orgs, gated by CRON_SECRET bearer check."},
  {"path":"src/app/api/internal/crm-lead-followup-alerts/run/route.ts","category":"INTERNAL_SECRET","reason":"Cron-triggered daily job that notifies lead owners of overdue follow-ups across all orgs, gated by CRON_SECRET bearer check."},
  {"path":"src/app/api/internal/crm-lead-scoring/run/route.ts","category":"INTERNAL_SECRET","reason":"Cron-triggered daily auto-scoring of new/stale CRM leads across all orgs, gated by CRON_SECRET bearer check."},
  {"path":"src/app/api/internal/crr-catchup-worker/run/route.ts","category":"INTERNAL_SECRET","reason":"Cron-triggered worker that re-drives stuck document extraction/embedding rows to completion, gated by CRON_SECRET bearer check."},
  {"path":"src/app/api/internal/dispatch-completion-monitor/run/route.ts","category":"INTERNAL_SECRET","reason":"Cron-triggered daily dispatch-completion staleness sweep across all orgs, gated by CRON_SECRET bearer check."},
  {"path":"src/app/api/internal/scheduler-bridge/run/route.ts","category":"INTERNAL_SECRET","reason":"Last hop of the pg_cron -> Edge Function scheduler bridge (BUILD-001 U-40), gated by a constant-time Bearer check against SCHEDULER_BRIDGE_INTERNAL_SECRET that fails closed; runs each due schedule as its owner, a write function only ever becomes a proposal."},
  {"path":"src/app/api/erp/procurement/quotations/route.ts","category":"STALE","reason":"Creates a supplier quotation for the org's RFQ workflow; correctly gated at member role via requirePermissionForUser."},
  {"path":"src/app/api/erp/procurement/rfqs/route.ts","category":"STALE","reason":"Creates an RFQ for the org's procurement workflow; correctly gated at member role via requirePermissionForUser."},
  {"path":"src/app/api/erp/procurement/rfqs/[id]/send/route.ts","category":"STALE","reason":"Marks an RFQ as sent to suppliers; correctly gated at member role via requirePermissionForUser."},
  {"path":"src/app/api/erp/purchase-credit-notes/route.ts","category":"STALE","reason":"Creates a draft purchase credit note; correctly gated at member role via requirePermissionForUser."},
  {"path":"src/app/api/erp/purchase-credit-notes/[id]/submit/route.ts","category":"STALE","reason":"Posts a purchase credit note's reversing GL entries; correctly gated at manager role via requirePermissionForUser."},
  {"path":"src/app/api/erp/returns/purchase/[id]/credit-note/route.ts","category":"STALE","reason":"Links a purchase return to a credit note; correctly gated at member role via requirePermissionForUser."},
  {"path":"src/app/api/erp/returns/sales/[id]/credit-note/route.ts","category":"STALE","reason":"Links a sales return to a credit note; correctly gated at member role via requirePermissionForUser."},
  {"path":"src/app/api/erp/sales-credit-notes/route.ts","category":"STALE","reason":"Creates a draft sales credit note; correctly gated at member role via requirePermissionForUser."},
  {"path":"src/app/api/erp/sales-credit-notes/[id]/submit/route.ts","category":"STALE","reason":"Posts a sales credit note's reversing GL entries; correctly gated at manager role via requirePermissionForUser."},
  {"path":"src/app/api/erp/sales-invoices/route.ts","category":"STALE","reason":"Creates a draft sales invoice; correctly gated at member role via requirePermissionForUser."},
  {"path":"src/app/api/erp/sales-invoices/[id]/e-invoice/route.ts","category":"STALE","reason":"Generates an e-invoice payload for a sales invoice; correctly gated at member role via requirePermissionForUser."},
  {"path":"src/app/api/erp/sales-invoices/[id]/submit/route.ts","category":"STALE","reason":"Posts a sales invoice to the GL and fires a financial webhook; correctly gated at manager role via requirePermissionForUser."},
  {"path":"src/app/api/erp/journal-entries/route.ts","category":"STALE","reason":"Creates a draft journal entry, gated at member rank via requirePermissionForUser (a requireRole wrapper the grep missed)."},
  {"path":"src/app/api/erp/journal-entries/[id]/submit/route.ts","category":"STALE","reason":"Posts (submits) a journal entry to the general ledger, gated at manager rank via requirePermissionForUser."},
  {"path":"src/app/api/erp/payment-entries/[id]/decide/route.ts","category":"STALE","reason":"Approves/rejects a payment entry; protected by a real manager-rank-or-above service-layer gate (canDecidePaymentEntry) the grep couldn't see."},
  {"path":"src/app/api/erp/statistical-key-figure-postings/route.ts","category":"TOKEN_SCOPED","reason":"Posts a statistical key figure value (CO-006 actual/plan posting); actually gated by requirePermissionForUser->requireRole, not a real gap."},
  {"path":"src/app/api/erp/statistical-key-figure-types/route.ts","category":"TOKEN_SCOPED","reason":"Creates statistical key figure master-data types; actually gated by requirePermissionForUser->requireRole, not a real gap."},
  {"path":"src/app/api/esignature/sign/[token]/decline/route.ts","category":"TOKEN_SCOPED","reason":"Lets an external signer decline a signature via their emailed per-signer access token, validated against the DB with expiry."},
  {"path":"src/app/api/esignature/sign/[token]/submit/route.ts","category":"TOKEN_SCOPED","reason":"Lets an external signer submit their signature via a DB-validated per-signer access token in the URL."},
  {"path":"src/app/api/finance/ai-cost-reconciliation/route.ts","category":"TOKEN_SCOPED","reason":"Records/lists AI-cost reconciliation entries against actual provider invoices; actually gated by an inline dbUser.role !== 'veridian_admin' check, not a real gap."},
  {"path":"src/app/api/forge/submit/route.ts","category":"PUBLIC_BY_DESIGN","reason":"Public marketing/intake form submission endpoint for the Forge product, intentionally open to anonymous visitors."},
  {"path":"src/app/api/guest-chat/[token]/messages/route.ts","category":"TOKEN_SCOPED","reason":"Lets a guest post a chat message into their token-scoped support conversation; the token is looked up and expiry/revocation-checked in the DB."},
  {"path":"src/app/api/guest-chat/[token]/survey/route.ts","category":"TOKEN_SCOPED","reason":"Lets a guest submit a CSAT/NPS satisfaction survey for their resolved support ticket via a validated, expiry-checked token."},
  {"path":"src/app/api/public/portal/[orgSlug]/tickets/route.ts","category":"PUBLIC_BY_DESIGN","reason":"Public, rate-limited endpoint letting anonymous visitors submit a support ticket to a specific org's helpdesk via its slug."},
  {"path":"src/app/api/v1/platform/provision-org/route.ts","category":"INTERNAL_SECRET","reason":"Service-to-service endpoint letting a trusted platform application provision a brand-new VERIDIAN org and its first API key."},
  {"path":"src/app/api/v1/projexa/quotations/[id]/convert/route.ts","category":"STALE","reason":"Converts an approved/sent quotation into a sales order, gated by permission-service's role-mapped check."},
  {"path":"src/app/api/v1/projexa/quotations/[id]/revisions/route.ts","category":"STALE","reason":"Creates a new revision of a quotation, gated by permission-service's role-mapped check."},
  {"path":"src/app/api/v1/projexa/sales-orders/[id]/route.ts","category":"STALE","reason":"Updates a sales order's status through a lifecycle transition table, gated by permission-service's manager-rank check."},
  {"path":"src/app/api/vendor-portal/[token]/auctions/[auctionId]/bid/route.ts","category":"TOKEN_SCOPED","reason":"Lets an invited supplier submit a reverse-auction bid using their vendor-portal token."},
  {"path":"src/app/api/vendor-portal/[token]/bank-account/route.ts","category":"TOKEN_SCOPED","reason":"Lets a vendor submit a new bank account for themselves via their portal token."},
  {"path":"src/app/api/pms/billable-rates/route.ts","category":"STALE","reason":"Sets a project's/employee's billable rate; already correctly gated to admin+ via an inline hasRole() check the text search missed."},
  {"path":"src/app/api/pms/issue-statuses/route.ts","category":"STALE","reason":"Creates a project issue-status; already correctly gated to admin+ inside the service layer, invisible to a route-level text search."},
  {"path":"src/app/api/pms/issue-types/route.ts","category":"STALE","reason":"Creates a project issue-type; already correctly gated to admin+ inside the service layer, invisible to a route-level text search."},
  {"path":"src/app/api/invite-links/route.ts","category":"STALE","reason":"Lists and creates org invite links, gated inline to admin/manager roles."},
  {"path":"src/app/api/invite-links/[id]/route.ts","category":"STALE","reason":"Revokes an org invite link, gated inline to admin/manager roles."},
  {"path":"src/app/api/join-code/preview/route.ts","category":"PUBLIC_BY_DESIGN","reason":"Public pre-signup preview of what org/role a join code would grant."},
  {"path":"src/app/api/join-codes/route.ts","category":"STALE","reason":"Lets any org member mint/list join codes, rank-ceilinged and quota-limited by design."},
  {"path":"src/app/api/join-codes/[id]/route.ts","category":"STALE","reason":"Revokes a join code; non-privileged callers restricted to codes they created."},
  {"path":"src/app/api/mcp/route.ts","category":"TOKEN_SCOPED","reason":"Customer-facing MCP JSON-RPC server authenticated via a real hashed-and-looked-up API-key Bearer token."},
  {"path":"src/app/api/mcp/[token]/route.ts","category":"TOKEN_SCOPED","reason":"Per-user AI-link MCP endpoint authenticated by a real validated per-user token in the URL."},
  {"path":"src/app/api/me/route.ts","category":"STALE","reason":"Updates the caller's own profile name freely and org details only if the caller is an admin."},
  {"path":"src/app/api/track/route.ts","category":"PUBLIC_BY_DESIGN","reason":"Records an anonymous visitor analytics event from public marketing pages."},
  {"path":"src/app/api/track/offer/route.ts","category":"PUBLIC_BY_DESIGN","reason":"Decides and logs an anonymous exit-intent marketing offer for a visitor."},
  {"path":"src/app/api/webhooks/vercel-deployment/route.ts","category":"INTERNAL_SECRET","reason":"Receives Vercel's deployment webhook and records a deployment event, authenticated via HMAC signature rather than a user session."},
  {"path":"src/app/api/webhooks/resend-inbound/route.ts","category":"INTERNAL_SECRET","reason":"R-C17 (Platform: Email Engine). Receives Resend's inbound-email webhook and records/processes a received message, authenticated via Svix signature verification rather than a user session -- same posture as the Vercel deployment webhook above."},
  {"path":"src/app/api/stage0/conversations/[id]/messages/route.ts","category":"TOKEN_SCOPED","reason":"Stage-0 user posts/reads messages in a specific conversation, gated by a real per-resource active-membership DB check, not by requireRole."},
  {"path":"src/app/api/support-sessions/[id]/end/route.ts","category":"TOKEN_SCOPED","reason":"Ends a support/impersonation session early, gated by hasRole() checks for either veridian_admin or the specific target org's own admin."},
  {"path":"src/app/api/training/enrollments/[id]/start/route.ts","category":"SERVICE_LAYER_GATED","reason":"R75P2P5-G8 ownership-bypass fix: startEnrollment() in training-service.ts checks enrollment.employeeId !== ctx.userId -> 403 before flipping status, matching submitAttempt()'s own no-manager-override convention; the grep's requireRole()/requireRoleOrScope() scan can't see a service-layer ownership check."},
  {"path":"src/app/api/training/enrollments/[id]/complete/route.ts","category":"SERVICE_LAYER_GATED","reason":"R75P2P5-G8 ownership-bypass fix: markCourseComplete() in training-service.ts checks enrollment.employeeId !== ctx.userId -> 403 before marking complete, same convention as startEnrollment(); not visible to the route-file requireRole() grep."},
  {"path":"src/app/api/connectors/route.ts","category":"SERVICE_LAYER_GATED","reason":"Starts an OAuth connection flow; POST/GET filter to eq(connectorAccounts.userId, dbUser.id), self-scoped to the caller's own connector account (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/connectors/[toolkit]/sync/route.ts","category":"SERVICE_LAYER_GATED","reason":"Re-checks OAuth connection status; query and update both filter to eq(connectorAccounts.userId, dbUser.id), self-scoped (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/ai/team/capability-improvements/[id]/route.ts","category":"SERVICE_LAYER_GATED","reason":"POST close/reject actions gated by an inline `dbUser.role !== 'veridian_admin'` check (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/ai/team/dispatch/route.ts","category":"SERVICE_LAYER_GATED","reason":"POST and PATCH both gated by an inline `dbUser.role !== 'veridian_admin'` check (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/ai/team/executive-review/[id]/route.ts","category":"SERVICE_LAYER_GATED","reason":"POST gated by an inline `dbUser.role !== 'veridian_admin'` check (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/ai/team/monitor/dispatch-completion/route.ts","category":"SERVICE_LAYER_GATED","reason":"POST gated by an inline `dbUser.role !== 'veridian_admin'` check (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/ai/team/provider-outages/route.ts","category":"SERVICE_LAYER_GATED","reason":"GET and POST both gated by an inline `dbUser.role !== 'veridian_admin'` check (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/ai/team/re-audit/route.ts","category":"SERVICE_LAYER_GATED","reason":"GET and POST both gated by an inline `dbUser.role !== 'veridian_admin'` check (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/ai/team/re-audit/[id]/route.ts","category":"SERVICE_LAYER_GATED","reason":"DELETE gated by an inline `dbUser.role !== 'veridian_admin'` check (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/ai/team/review/route.ts","category":"SERVICE_LAYER_GATED","reason":"POST gated by an inline `dbUser.role !== 'veridian_admin'` check (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/ai/team/review-registry/route.ts","category":"SERVICE_LAYER_GATED","reason":"GET and POST both gated by an inline `dbUser.role !== 'veridian_admin'` check (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/ai/team/role-quality/route.ts","category":"SERVICE_LAYER_GATED","reason":"GET and POST both gated by an inline `dbUser.role !== 'veridian_admin'` check (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/ai-link/route.ts","category":"SERVICE_LAYER_GATED","reason":"Rotates the signed-in user's own AI-delegation link; revokeUserAiLink/getOrCreateUserAiLink receive only the authenticated caller's own id (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/assistants/[id]/route.ts","category":"SERVICE_LAYER_GATED","reason":"PATCH runs inside withTenantContext with userId: dbUser.id; Postgres RLS policy enforces current_user_id() = ai_assistants.user_id (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/assistants/[id]/memories/route.ts","category":"SERVICE_LAYER_GATED","reason":"POST performs an RLS-protected assistant lookup (same user_id policy as assistants/[id]) before creating the memory, enforcing ownership transitively (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/crm/sales-pipeline/summary/route.ts","category":"SERVICE_LAYER_GATED","reason":"resolveViewerScope() forces non-manager callers to their own data only -- a real role-based scoping mechanism, not a text-searchable role gate (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/delegations/route.ts","category":"SERVICE_LAYER_GATED","reason":"POST always sets delegatorUserId: dbUser.id -- a delegation can only ever be created in the caller's own name (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/delegations/[id]/route.ts","category":"SERVICE_LAYER_GATED","reason":"revokeDelegation() checks `existing.delegatorUserId !== ctx.userId` and refuses if the caller is not the original delegator (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/conversations/workflow-thread/route.ts","category":"SERVICE_LAYER_GATED","reason":"createWorkflowThread() is created with userId: dbUser.id -- the caller is always the sole participant (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/conversations/[id]/messages/route.ts","category":"SERVICE_LAYER_GATED","reason":"sendMessage() calls assertParticipant(db, conversationId, ctx.userId) before sending (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/conversations/[id]/read/route.ts","category":"SERVICE_LAYER_GATED","reason":"markConversationRead() calls assertParticipant() and updates only the caller's own participant row (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/conversations/[id]/regenerate/route.ts","category":"SERVICE_LAYER_GATED","reason":"regenerateAiReply() calls assertParticipant(db, conversationId, ctx.userId) before regenerating (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/conversations/[id]/veri-participant/route.ts","category":"SERVICE_LAYER_GATED","reason":"setVeriGroupParticipant() calls assertParticipant() before modifying VERI's participation (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/crm/accounts/route.ts","category":"SERVICE_LAYER_GATED","reason":"createAccount() calls assertGate(canCreateCrmRecord(ctx.dbUser.role)), requiring member rank or higher (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/crm/accounts/bulk-reassign/route.ts","category":"SERVICE_LAYER_GATED","reason":"bulkReassignAccounts() calls assertGate(canReassignOrDeleteAccount(ctx.dbUser.role)), requiring manager rank or higher (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/crm/accounts/import/route.ts","category":"SERVICE_LAYER_GATED","reason":"importAccountsFromRows() calls assertGate(canCreateCrmRecord(ctx.dbUser.role)), requiring member rank or higher (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/crm/accounts/[id]/route.ts","category":"SERVICE_LAYER_GATED","reason":"updateAccount/deleteAccount call canEditAccount / assertGate(canReassignOrDeleteAccount), requiring member-rank-or-owner (manager rank for reassignment/delete) (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/crm/accounts/[id]/analyze/route.ts","category":"SERVICE_LAYER_GATED","reason":"analyzeAccountHealth() calls assertGate(canEditAccount(...)), requiring member rank + ownership or manager rank (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/crm/accounts/[id]/contacts/route.ts","category":"SERVICE_LAYER_GATED","reason":"createContact() calls assertGate(canEditAccount(...)), the same gate as editing the parent account (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/crm/accounts/[id]/link-opportunity/route.ts","category":"SERVICE_LAYER_GATED","reason":"linkOpportunityToAccount() calls assertGate(canEditAccount(...)), the same gate as editing the parent account (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/crm/contacts/[id]/route.ts","category":"SERVICE_LAYER_GATED","reason":"updateContact/deleteContact both call assertGate(canEditAccount(...)), requiring member rank + ownership or manager rank (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/crm/enablement/route.ts","category":"SERVICE_LAYER_GATED","reason":"enableProductBranchForOrg/disableProductBranchForOrg both check `!hasRole(ctx.dbUser, \"admin\")` and throw (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/crm/leads/route.ts","category":"SERVICE_LAYER_GATED","reason":"createLead() calls assertGate(canCreateCrmRecord(ctx.role)), requiring member rank (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/crm/leads/bulk-reassign/route.ts","category":"SERVICE_LAYER_GATED","reason":"bulkReassignLeads() calls assertGate(canReassignOrDeleteLead(ctx.role)), requiring manager rank (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/crm/leads/[id]/route.ts","category":"SERVICE_LAYER_GATED","reason":"updateLead/deleteLead call canEditLead / assertGate(canReassignOrDeleteLead), requiring the appropriate rank (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/crm/leads/[id]/convert-to-account/route.ts","category":"SERVICE_LAYER_GATED","reason":"convertLeadToAccount() calls assertGate(canCreateCrmRecord(ctx.dbUser.role)), requiring member rank (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/crm/opportunities/route.ts","category":"SERVICE_LAYER_GATED","reason":"createOpportunity() enforces canCreateCrmRecord(ctx.role), requiring MEMBER_RANK and blocking viewer/client_viewer/external_auditor (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/crm/opportunities/[id]/route.ts","category":"SERVICE_LAYER_GATED","reason":"PATCH/DELETE enforce canReassignOrDeleteOpportunity or canEditOpportunity by rank (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/erp/bank-reconciliation/import/route.ts","category":"SERVICE_LAYER_GATED","reason":"requirePermissionForUser(dbUser, 'erp.banking.import_statement') enforces member-rank permission (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/erp/bank-reconciliation/lines/[id]/ignore/route.ts","category":"SERVICE_LAYER_GATED","reason":"requirePermissionForUser(dbUser, 'erp.banking.ignore_line') enforces member-rank permission (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/erp/bank-reconciliation/lines/[id]/match/route.ts","category":"SERVICE_LAYER_GATED","reason":"requirePermissionForUser(dbUser, 'erp.banking.match_line') enforces member-rank permission (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/erp/buying/goods-receipts/items/[itemId]/putaway/route.ts","category":"SERVICE_LAYER_GATED","reason":"requirePermissionForUser(dbUser, 'erp.goods_receipts.update_putaway') enforces member-rank permission (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/erp/buying/goods-receipts/[id]/putaway/route.ts","category":"SERVICE_LAYER_GATED","reason":"requirePermissionForUser(dbUser, 'erp.goods_receipts.putaway') enforces member-rank permission (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/erp/cash-accounts/route.ts","category":"SERVICE_LAYER_GATED","reason":"requirePermissionForUser(dbUser, 'erp.cash_accounts.create') enforces member-rank permission (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/hr/expenses/route.ts","category":"SERVICE_LAYER_GATED","reason":"createExpenseClaim() is called with userId: dbUser.id -- self-scoped to the caller's own claim (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/hr/leave-requests/route.ts","category":"SERVICE_LAYER_GATED","reason":"requestLeave() is called with userId: dbUser.id -- self-scoped to the caller's own request (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/hr/loans/route.ts","category":"SERVICE_LAYER_GATED","reason":"requestLoan() is called with userId: dbUser.id -- self-scoped to the caller's own application (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/instruction-mismatches/[id]/route.ts","category":"SERVICE_LAYER_GATED","reason":"resolveInstructionMismatch() checks `commitment.assignerId !== ctx.userId` and refuses if the caller is not the original assigner (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/hr/attendance/route.ts","category":"SERVICE_LAYER_GATED","reason":"Self-marking is intentionally open; marking someone ELSE's attendance requires requirePermissionForUser(dbUser, 'erp.hr_attendance.mark_other') (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/hr/attendance/bulk/route.ts","category":"SERVICE_LAYER_GATED","reason":"requirePermissionForUser(dbUser, 'erp.hr_attendance.mark_other') is called unconditionally before any bulk update (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/hr/attendance/check-in/route.ts","category":"SERVICE_LAYER_GATED","reason":"Always scoped to userId: dbUser.id -- the caller can only check themself in (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/hr/attendance/check-out/route.ts","category":"SERVICE_LAYER_GATED","reason":"Always scoped to userId: dbUser.id -- the caller can only check themself out (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/hr/attendance/holidays/route.ts","category":"SERVICE_LAYER_GATED","reason":"requirePermissionForUser(dbUser, 'erp.hr_attendance.holiday_manage') is required before creating a holiday (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/hr/attendance/holidays/[id]/route.ts","category":"SERVICE_LAYER_GATED","reason":"requirePermissionForUser(dbUser, 'erp.hr_attendance.holiday_manage') is required before deleting a holiday (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/pms/time-entries/route.ts","category":"SERVICE_LAYER_GATED","reason":"logTime() always writes userId: ctx.userId -- self-scoped to the caller's own time entry (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/pms/time-entries/[id]/route.ts","category":"SERVICE_LAYER_GATED","reason":"deleteTimeEntry() checks `existing.userId !== ctx.userId` and refuses otherwise (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/pms/time-entries/[id]/submit/route.ts","category":"SERVICE_LAYER_GATED","reason":"submitTimeEntry() checks `existing.userId !== ctx.userId` and refuses otherwise (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/prompt-eval/cases/route.ts","category":"SERVICE_LAYER_GATED","reason":"createEvalCase() calls requirePromptPermissionForUser(ctx.dbUser, 'prompt.eval.create_case') (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/prompt-os/localize/route.ts","category":"SERVICE_LAYER_GATED","reason":"localizePromptVersion() calls requirePromptPermissionForUser(ctx.dbUser, 'prompt.localization.create') (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/v1/projexa/timesheets/[id]/submit/route.ts","category":"SERVICE_LAYER_GATED","reason":"submitTimeEntry() checks `existing.userId !== ctx.userId` via the established acting-user proxy pattern (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/veri-chat/conversations/[id]/context/route.ts","category":"SERVICE_LAYER_GATED","reason":"setConversationContext() calls assertParticipant(ctx.orgId, ctx.userId, conversationId) (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/veri-chat/conversations/[id]/guest-access/route.ts","category":"SERVICE_LAYER_GATED","reason":"createGuestAccess()/listGuestAccess() both call assertParticipant() (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/veri-chat/conversations/[id]/share-links/route.ts","category":"SERVICE_LAYER_GATED","reason":"createShareLink()/listShareLinks() both call assertParticipant() (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/veri-chat/guest-access/[id]/route.ts","category":"SERVICE_LAYER_GATED","reason":"revokeGuestAccess() calls assertParticipant() after loading the record (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/veri-chat/messages/[id]/attachments/route.ts","category":"SERVICE_LAYER_GATED","reason":"attachDocumentToMessage() calls assertParticipant() after loading the message (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/pms/saved-views/route.ts","category":"SERVICE_LAYER_GATED","reason":"createSavedView() always sets ownedById: ctx.userId (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/pms/saved-views/[id]/route.ts","category":"SERVICE_LAYER_GATED","reason":"updateSavedView/deleteSavedView both check `existing.ownedById !== ctx.userId` (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/me/onboarding-stage/route.ts","category":"SERVICE_LAYER_GATED","reason":"PATCH updates users WHERE eq(users.id, dbUser.id) -- restricted to the caller's own record (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/notifications/[id]/read/route.ts","category":"SERVICE_LAYER_GATED","reason":"Route checks eq(notifications.userId, dbUser.id) before allowing the PATCH (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/tickets/[id]/intelligence/route.ts","category":"SERVICE_LAYER_GATED","reason":"analyzeTicket() calls getTicket() which invokes assertParticipant() (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/training/enrollments/[id]/attempts/route.ts","category":"SERVICE_LAYER_GATED","reason":"submitAttempt() throws 403 if `enrollment.employeeId !== ctx.userId` (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/veri-chat/share-links/[id]/route.ts","category":"SERVICE_LAYER_GATED","reason":"revokeShareLink() calls assertParticipant() before allowing revocation (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/veri-chat/share-target/route.ts","category":"SERVICE_LAYER_GATED","reason":"importSharedContent() creates/retrieves a conversation with contextEntityId=userId -- restricted to the caller's own inbox (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/veri-reward/referral/route.ts","category":"SERVICE_LAYER_GATED","reason":"getOrCreateReferralLink() is called with dbUser.id -- restricted to the caller's own referral link (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/veri-reward/streak/route.ts","category":"SERVICE_LAYER_GATED","reason":"recordStreakCheckIn() is called with dbUser.id -- restricted to the caller's own streak (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/sales-hq/commission-plans/route.ts","category":"SERVICE_LAYER_GATED","reason":"createOrUpdateCommissionPlan() calls requireAdmin(ctx), enforcing veridian_admin (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/sales-hq/partners/route.ts","category":"SERVICE_LAYER_GATED","reason":"createSalesPartner() calls requireAdmin(ctx), enforcing veridian_admin (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/sales-hq/partners/[id]/route.ts","category":"SERVICE_LAYER_GATED","reason":"revokePartnerToken/rotatePartnerToken/suspendSalesPartner all call requireAdmin(ctx) (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/sales-hq/referral-links/route.ts","category":"SERVICE_LAYER_GATED","reason":"createReferralLink() calls requireAdmin(ctx), enforcing veridian_admin (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/sales-hq/visitors/analyze/route.ts","category":"SERVICE_LAYER_GATED","reason":"Inline `!hasRole(dbUser, \"veridian_admin\")` check returns 403 before analyzeFunnelWithAI (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/settings/module-rules/route.ts","category":"SERVICE_LAYER_GATED","reason":"module-rule-service.ts enforces `if (!hasRole(ctx.dbUser, \"admin\")) throw` (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/settings/org-limits/route.ts","category":"SERVICE_LAYER_GATED","reason":"Inline check requires `dbUser.role === \"admin\" || dbUser.role === \"manager\"` (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/settings/passcode/route.ts","category":"SERVICE_LAYER_GATED","reason":"setPasscode(dbUser.id, passcode) is self-scoped to the caller's own account (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/settings/prompts/route.ts","category":"SERVICE_LAYER_GATED","reason":"requirePromptPermissionForUser(ctx.dbUser, 'prompt.version.create') enforces veridian_admin (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/settings/subscription-plan/route.ts","category":"SERVICE_LAYER_GATED","reason":"Inline check requires `dbUser.role === \"admin\"` (R75P2 W2-01 re-verify)."},
  {"path":"src/app/api/crm/opportunities/[id]/follow-up-task/route.ts","category":"SERVICE_LAYER_GATED","reason":"R75P2P5-G2: createFollowUpTaskFromOpportunity() calls assertGate(canEditOpportunity(role, opp.ownerId, userId)), owner-or-manager -- not visible to the requireRole()/requireRoleOrScope() route-file grep."},
  {"path":"src/app/api/crm/activities/route.ts","category":"SERVICE_LAYER_GATED","reason":"R75P2P5-G2: createActivity() calls assertGate(canCreateCrmRecord(role)), member rank+ -- not visible to the grep."},
  {"path":"src/app/api/crm/leads/[id]/follow-up-task/route.ts","category":"SERVICE_LAYER_GATED","reason":"R75P2P5-G2: createFollowUpTaskFromLead() calls assertGate(canEditLead(role, lead.ownerId, userId)), owner-or-manager -- not visible to the grep."},
  {"path":"src/app/api/crm/leads/[id]/score/route.ts","category":"SERVICE_LAYER_GATED","reason":"R75P2P5-G2: scoreLead() calls assertGate(canEditLead(role, lead.ownerId, userId)), owner-or-manager -- not visible to the grep. Falsifiability personally re-verified: disabling the gate line made 2 tests fail, restoring it made all 90 pass."},
  {"path":"src/app/api/crm/lost-reasons/route.ts","category":"SERVICE_LAYER_GATED","reason":"R75P2P5-G2: POST calls requirePermissionForUser(dbUser, \"crm.lost_reasons.manage\") against a new manager-rank ERP_ACTION_ROLES entry, matching the sibling crm.pipeline_stages.manage mechanism; GET stays ungated by design (read access, matches this table's own convention)."},
  {"path":"src/app/api/crm/lost-reasons/[id]/route.ts","category":"SERVICE_LAYER_GATED","reason":"R75P2P5-G2: PATCH calls requirePermissionForUser(dbUser, \"crm.lost_reasons.manage\"), same registry entry as crm/lost-reasons above."},
  {"path":"src/app/api/crm/opportunities/[id]/analyze/route.ts","category":"SERVICE_LAYER_GATED","reason":"R75P2P5-G2: analyzeOpportunity() calls assertGate(canEditOpportunity(role, opp.ownerId, userId)), owner-or-manager -- not visible to the grep."},
  //
  // WO-DPDP-001 (2026-09-16): the entire dpdp/* mutating surface, same real
  // reasoning as scripts/check-route-auth-guard.mjs's own dpdp exemption
  // block (kept in sync with that one) -- dpdp.identity is a deliberately
  // separate identity plane from compliance.users, so this grep's three
  // named guard functions (which all read a compliance.users-backed
  // dbUser/role) are structurally inapplicable, not omitted. Every
  // SERVICE_LAYER_GATED route below calls requireDpdpSession() /
  // requireDpdpIdentity(), the DPDP-side equivalent (verified by reading
  // each handler directly, same as every other entry in this list) --
  // several additionally check `.level === "owner"` inline for the
  // "only the boss" actions the owner-supplied artefact specifies. The
  // TOKEN_SCOPED ones are reached by an opaque bearer token in the URL, no
  // session at all by design (Data Principal journeys / the free public
  // org page, work order 4.5) -- the same class as this file's own
  // client-portal/[token] entries above. PUBLIC_BY_DESIGN: request-link IS
  // the sign-in mechanism (cannot itself require a session); logout reads
  // its own cookie directly and no-ops harmlessly if absent.
  {"path":"src/app/api/dpdp/auth/request-link/route.ts","category":"PUBLIC_BY_DESIGN","reason":"Issues a passwordless magic-link email; this IS the sign-in mechanism, so it cannot itself require a dpdp session."},
  {"path":"src/app/api/dpdp/auth/logout/route.ts","category":"PUBLIC_BY_DESIGN","reason":"Reads its own session cookie directly and revokes it; a missing/absent cookie is a harmless no-op, not a privilege boundary."},
  {"path":"src/app/api/dpdp/p/[token]/consent/route.ts","category":"TOKEN_SCOPED","reason":"Data Principal consent capture via an opaque bearer token in the URL (dpdp.consent_token), no account by design (work order 4.5) -- same class as this file's client-portal/[token] entries."},
  {"path":"src/app/api/dpdp/p/[token]/grievance/route.ts","category":"TOKEN_SCOPED","reason":"Same consent-token gate as p/[token]/consent above -- resolveConsentToken() validates the token against dpdp.consent_token before anything is written."},
  {"path":"src/app/api/dpdp/p/[token]/rights-request/route.ts","category":"TOKEN_SCOPED","reason":"Same consent-token gate as p/[token]/consent above."},
  {"path":"src/app/api/dpdp/g/[slug]/rights-request/route.ts","category":"TOKEN_SCOPED","reason":"Reached from the org's free public page (dpdp.public_page), gated on that org's own published slug resolving to a live page -- no session by design, the public-facing \"ask them to delete my data\" entry point."},
  {"path":"src/app/api/dpdp/task-link/[token]/route.ts","category":"TOKEN_SCOPED","reason":"WO-DPDP-005/007 one-click task-answer email link, same shape as the p/[token]/* consent routes above -- no session by design, a real person clicks straight from their inbox. POST (added 2026-09-18, HIGH-severity fix) calls answerTaskViaEmailToken(), which validates the token before writing; GET is now read-only (previewTaskEmailToken()) precisely so a mail-client link-prefetcher can no longer mutate state."},
  {"path":"src/app/api/dpdp/organisations/route.ts","category":"SERVICE_LAYER_GATED","reason":"POST calls requireDpdpIdentity() (the org-bootstrap case has no active org yet); GET does too."},
  {"path":"src/app/api/dpdp/organisations/switch/route.ts","category":"SERVICE_LAYER_GATED","reason":"requireDpdpIdentity(), then switchDpdpActiveOrg() verifies the identity actually holds an active membership in the target org before switching."},
  {"path":"src/app/api/dpdp/members/route.ts","category":"SERVICE_LAYER_GATED","reason":"requireDpdpSession(); POST additionally requires `ctx.level === \"owner\"` inline (\"Only the boss can add people\")."},
  {"path":"src/app/api/dpdp/members/[membershipId]/revoke/route.ts","category":"SERVICE_LAYER_GATED","reason":"requireDpdpSession() + inline `ctx.level === \"owner\"` check (\"Only the boss can remove people\")."},
  {"path":"src/app/api/dpdp/data-map/route.ts","category":"SERVICE_LAYER_GATED","reason":"requireDpdpSession() on both GET and POST."},
  {"path":"src/app/api/dpdp/data-map/[locationId]/ask/route.ts","category":"SERVICE_LAYER_GATED","reason":"requireDpdpSession()."},
  {"path":"src/app/api/dpdp/data-map/[locationId]/confirm/route.ts","category":"SERVICE_LAYER_GATED","reason":"requireDpdpSession()."},
  {"path":"src/app/api/dpdp/obligations/[obligationId]/submit/route.ts","category":"SERVICE_LAYER_GATED","reason":"requireDpdpSession()."},
  {"path":"src/app/api/dpdp/obligations/[obligationId]/stuck/route.ts","category":"SERVICE_LAYER_GATED","reason":"requireDpdpSession()."},
  {"path":"src/app/api/dpdp/obligations/[obligationId]/not-my-job/route.ts","category":"SERVICE_LAYER_GATED","reason":"requireDpdpSession()."},
  {"path":"src/app/api/dpdp/obligations/[obligationId]/accept/route.ts","category":"SERVICE_LAYER_GATED","reason":"requireDpdpSession()."},
  {"path":"src/app/api/dpdp/obligations/[obligationId]/reject/route.ts","category":"SERVICE_LAYER_GATED","reason":"requireDpdpSession()."},
  {"path":"src/app/api/dpdp/obligations/[obligationId]/assign/route.ts","category":"SERVICE_LAYER_GATED","reason":"requireDpdpSession() + inline `ctx.level === \"owner\"` check (\"Only the boss can give a job to someone\")."},
  {"path":"src/app/api/dpdp/artefacts/route.ts","category":"SERVICE_LAYER_GATED","reason":"requireDpdpSession() on both GET and POST."},
  {"path":"src/app/api/dpdp/artefacts/[artefactId]/accept/route.ts","category":"SERVICE_LAYER_GATED","reason":"requireDpdpSession()."},
  {"path":"src/app/api/dpdp/relationships/route.ts","category":"SERVICE_LAYER_GATED","reason":"requireDpdpSession() on both GET and POST; POST additionally requires `ctx.level === \"owner\"` inline."},
  {"path":"src/app/api/dpdp/relationships/[relationshipId]/sign/route.ts","category":"SERVICE_LAYER_GATED","reason":"requireDpdpSession(); signRelationshipAgreement() additionally re-checks the relationship's fromOrg equals the caller's own org before allowing the signature."},
  {"path":"src/app/api/dpdp/consent-campaigns/route.ts","category":"SERVICE_LAYER_GATED","reason":"requireDpdpSession()."},
  {"path":"src/app/api/dpdp/principal-groups/route.ts","category":"SERVICE_LAYER_GATED","reason":"requireDpdpSession() on both GET and POST."},
  {"path":"src/app/api/dpdp/rights-requests/[requestId]/answer/route.ts","category":"SERVICE_LAYER_GATED","reason":"requireDpdpSession()."},
  {"path":"src/app/api/dpdp/grievances/[grievanceId]/escalate/route.ts","category":"SERVICE_LAYER_GATED","reason":"requireDpdpSession()."},
  {"path":"src/app/api/dpdp/grievances/[grievanceId]/officer-decision/route.ts","category":"SERVICE_LAYER_GATED","reason":"requireDpdpSession()."},
  {"path":"src/app/api/dpdp/grievance-officer/route.ts","category":"SERVICE_LAYER_GATED","reason":"requireDpdpSession() on both GET and POST; POST additionally requires `ctx.level === \"owner\"` inline."},
  {"path":"src/app/api/dpdp/public-page/publish/route.ts","category":"SERVICE_LAYER_GATED","reason":"requireDpdpSession() + inline `ctx.level === \"owner\"` check."},
  {"path":"src/app/api/dpdp/notices/route.ts","category":"SERVICE_LAYER_GATED","reason":"requireDpdpSession() on both GET and POST; POST additionally requires `ctx.level === \"owner\"` inline."},
  {"path":"src/app/api/dpdp/breach/route.ts","category":"SERVICE_LAYER_GATED","reason":"requireDpdpSession() on both GET and POST."},
  // WO-DPDP-002/003/004 (2026-09-16): 7 more dpdp/* mutating routes added
  // after the original WO-DPDP-001 sweep above, same reasoning -- dpdp has
  // its own separate auth plane and this grep-based classifier cannot see
  // requireDpdpSession()/requireDpdpSigner() as a real gate.
  {"path":"src/app/api/dpdp/referral/route.ts","category":"SERVICE_LAYER_GATED","reason":"requireDpdpSession() on both GET and POST."},
  {"path":"src/app/api/dpdp/partner/route.ts","category":"SERVICE_LAYER_GATED","reason":"requireDpdpSession() on both GET and POST."},
  {"path":"src/app/api/dpdp/attest/route.ts","category":"SERVICE_LAYER_GATED","reason":"requireDpdpSigner() (can_sign, not level===\"owner\" -- WO-DPDP-003 3) on both GET and POST."},
  {"path":"src/app/api/dpdp/ai-link/route.ts","category":"SERVICE_LAYER_GATED","reason":"requireDpdpSession() on both GET and POST."},
  {"path":"src/app/api/dpdp/ai-work/route.ts","category":"SERVICE_LAYER_GATED","reason":"requireDpdpSession() on both GET and POST."},
  {"path":"src/app/api/dpdp/ai-work/[proposalId]/apply/route.ts","category":"SERVICE_LAYER_GATED","reason":"requireDpdpSession(), then applyAiProposal() re-checks the proposal's org against the caller's active org."},
  {"path":"src/app/api/dpdp/ai-work/[proposalId]/discard/route.ts","category":"SERVICE_LAYER_GATED","reason":"requireDpdpSession(), then discardAiProposal() re-checks the proposal's org against the caller's active org."},
  {"path":"src/app/api/dpdp/breach/[breachId]/board-notified/route.ts","category":"SERVICE_LAYER_GATED","reason":"requireDpdpSession()."},
  {"path":"src/app/api/dpdp/breach/[breachId]/individuals-notified/route.ts","category":"SERVICE_LAYER_GATED","reason":"requireDpdpSession()."},
  {"path":"src/app/api/dpdp/exposure/route.ts","category":"SERVICE_LAYER_GATED","reason":"requireDpdpSession() on both GET and POST."}
]

const KNOWN_OPEN_GAPS: Array<{ path: string; category: string; reason: string }> = []

describe("authz-gap inventory (R75 Phase 2 drift guard)", () => {
  const onDisk = routesOnDisk()
  const mutating = onDisk.filter((r) => r.verbs.length > 0)
  const mutatingByPath = new Map(mutating.map((r) => [r.path, r]))
  const exemptPaths = new Set(EXEMPT_ROUTES.map((r) => r.path))
  const openGapPaths = new Set(KNOWN_OPEN_GAPS.map((r) => r.path))

  test("every mutating route not directly protected is either EXEMPT or a KNOWN_OPEN_GAP -- catches a NEW untracked gap", () => {
    const untracked = mutating
      .filter((r) => !r.protected && !exemptPaths.has(r.path) && !openGapPaths.has(r.path))
      .map((r) => r.path)
      .sort()
    expect(untracked).toEqual([])
  })

  test("every EXEMPT_ROUTES entry is a real, currently-unprotected mutating route on disk -- catches a stale exemption", () => {
    const stale = EXEMPT_ROUTES
      .filter((r) => {
        const info = mutatingByPath.get(r.path)
        return !info || info.protected
      })
      .map((r) => r.path)
      .sort()
    expect(stale).toEqual([])
  })

  test("every KNOWN_OPEN_GAPS entry is a real, currently-unprotected mutating route on disk -- catches a gap that was fixed without updating this list", () => {
    const stale = KNOWN_OPEN_GAPS
      .filter((r) => {
        const info = mutatingByPath.get(r.path)
        return !info || info.protected
      })
      .map((r) => r.path)
      .sort()
    expect(stale).toEqual([])
  })

  test("no path is listed in both EXEMPT_ROUTES and KNOWN_OPEN_GAPS", () => {
    const overlap = [...exemptPaths].filter((p) => openGapPaths.has(p)).sort()
    expect(overlap).toEqual([])
  })

  test("headline counts match the R75 Phase 2 audit, as of 2026-09-05", () => {
    const protectedCount = mutating.filter((r) => r.protected).length
    // R80 (2026-09-08): 831 -> 832 and 630 -> 631. Exactly one new mutating
    // route, PATCH /api/v1/construction/boq/[id] -- VERIDIAN had no BOQ-header
    // write path at all, so PROJEXA's /api/scope/[id] proxy would have 405'd.
    // It is counted as PROTECTED, not exempted and not a known gap: it calls
    // requireAuthOrApiKey() then requireRoleOrScope(ctx, "member", "write"),
    // copied verbatim from its sibling boq/line-items/[id]. Measured rather
    // than assumed -- the unprotected-and-not-exempt set is still empty, and
    // the sum invariant below (631 + 201 + 0 = 832) still holds, which is the
    // property this guard actually exists to defend.
    //
    // R85 Addendum 3 v4 Phase 6 (2026-09-12): 832 -> 833 and 631 -> 632.
    // Exactly one new mutating route, PATCH /api/v1/construction/cost-
    // visibility -- the cost-visibility config API (gates 6-01/6-02). Counted
    // as PROTECTED: it calls requireAuthOrApiKey() then
    // requireRoleOrScope(ctx, "admin", "write"), a materially HIGHER bar than
    // this file's own sibling BOQ write routes, deliberately -- see that
    // route's own header comment ("the single most important line of defense
    // in this phase" alongside the DB CHECK constraint). Same measured-not-
    // assumed posture as R80's entry above: the unprotected-and-not-exempt
    // set is still empty, and the sum invariant still holds.
    //
    // R85 Addendum 3 v4 Phase 7 (2026-09-13): +2 mutating routes, both under
    // the new /api/v1/construction/boq/[id]/excel/ family (D89, Excel round
    // trip): POST .../excel/diff and POST .../excel/apply. Both counted as
    // PROTECTED: each calls requireAuthOrApiKey() then
    // requireRoleOrScope(ctx, "member", "write") -- the SAME floor this
    // file's own sibling boq/line-items/[id] PATCH already uses for editing a
    // BOQ line. (GET .../excel/export is a read, not a mutating verb, and is
    // not counted here at all.)
    //
    // R85 Addendum 3 v4 Phase 10 (2026-09-12, what-if / scenario engine),
    // MERGED ALONGSIDE Phase 7 above (both phases branched from the same
    // 833/632 base independently -- this merge combines both deltas rather
    // than re-deriving from scratch): +4 new mutating route FILES (one entry
    // per file, not per verb -- [id]/adjustments/route.ts exports both POST
    // and DELETE and still counts once): boq-scenarios/route.ts (POST),
    // boq-scenarios/[id]/adjustments/route.ts (POST+DELETE),
    // boq-scenarios/[id]/commit/route.ts (POST),
    // boq-scenarios/target-seek/route.ts (POST). All four are grep-visible
    // PROTECTED, not exempted and not a known gap: the first three call
    // requireAuthOrApiKey() then requireRoleOrScope(ctx, "manager", ...),
    // the commit route calls requireRole(ctx.dbUser, "manager") -- both are
    // in GUARD_CALLS above. (This phase's other two new route files,
    // boq-scenarios/[id]/route.ts and boq-scenarios/compare/route.ts, are
    // GET-only and are correctly excluded from `mutating` entirely.)
    //
    // Combined: 833 + 2 (Phase 7) + 4 (Phase 10) = 839 mutating,
    // 632 + 2 + 4 = 638 protected. Re-measured directly against this merged
    // branch's own filesystem by actually running this test, not added on
    // paper -- the unprotected-and-not-exempt set is still empty, and the
    // sum invariant below (638 + 201 + 0 = 839) still holds.
    // WO-DPDP-001 (2026-09-16): +35 mutating route FILES, all under the new
    // src/app/api/dpdp/** surface (one entry per file, matching this test's
    // own per-file-not-per-verb convention -- e.g. relationships/route.ts
    // exports both GET's sibling POST and is counted once). All 35 are
    // EXEMPT (29 SERVICE_LAYER_GATED via requireDpdpSession()/
    // requireDpdpIdentity(), 4 TOKEN_SCOPED via an opaque bearer token, 2
    // PUBLIC_BY_DESIGN) -- none are grep-visible PROTECTED, since
    // requireRole()/requireRoleOrScope()/requireReportsReadAccess() all
    // read a compliance.users-backed dbUser/role that dpdp.identity, a
    // deliberately separate plane, does not have. Re-measured directly
    // against this branch's own filesystem by running this test, not added
    // on paper: 840 + 35 = 875 mutating, 638 protected (unchanged -- none
    // of the 35 are grep-protected), 202 + 35 = 237 exempt, 0 open gaps,
    // and 638 + 237 + 0 = 875 still holds.
    // Sumeet requirement #2 (2026-09-18): +2 mutating route files --
    // v1/projexa/milestones/route.ts's POST and
    // v1/projexa/milestones/[id]/route.ts's PATCH. Both grep-visible
    // PROTECTED (requireRoleOrScope(ctx, "member", "write"), same call as
    // the sibling v1/projexa/schedule/route.ts's POST already in this
    // count), not exempted and not a known gap. (v1/projexa/billing-claims/
    // route.ts is GET-only and is correctly excluded from `mutating`
    // entirely, same as boq-scenarios/[id]/route.ts above.)
    // Sumeet requirement #3 follow-up (billing-milestones write UI,
    // 2026-09-18): +2 more mutating route files --
    // v1/projexa/billing-claims/[id]/route.ts's PATCH (draft/submit/approve/
    // reject/invoice transitions). Wait -- that's one file; the second is
    // this same phase's POST added to v1/projexa/billing-claims/route.ts
    // itself (createProgressClaim), which the R-99/R-100 pass above had
    // shipped GET-only. Both grep-visible PROTECTED the same way.
    // (D1 2026-10-10: tax-templates/route.ts POST + tax-templates/accounts/route.ts POST are now mutating, +2, both requireRoleOrScope manager; it was GET-only and correctly
    // excluded from `mutating` entirely, same as boq-scenarios/[id]/route.ts
    // above.)
    // WO-DPDP-005/007 (2026-09-18, HIGH-severity fix): +1 mutating route file
    // -- dpdp/task-link/[token]/route.ts's POST (GET used to answer the task
    // directly; now GET only previews, POST answers). TOKEN_SCOPED, same
    // shape as the p/[token]/* consent routes above.
    //
    // PROJEXA-E2E-001 / WO-PROJEXA-AI-LINK-001 follow-up (2026-09-21): +1
    // mutating route file -- v1/projexa/tasks/[id]/route.ts gained a PATCH
    // (the GET already there is not a mutating verb and was never counted).
    // Grep-visible PROTECTED, not exempted and not a known gap: it calls
    // requireAuthOrApiKey() then requireRoleOrScope(ctx, "member", "write"),
    // the same floor its own sibling POST on v1/projexa/tasks/route.ts
    // already uses.
    //
    // PROJEXA-BUILD-001 U-37 (2026-09-25): +1 mutating route file --
    // v1/projexa/projects/from-document/route.ts's POST (create a project and
    // its BOQ from an uploaded xlsx workbook). Grep-visible PROTECTED, not
    // exempted and not a known gap: it calls requireAuthOrApiKey() then
    // requireRoleOrScope(ctx, "member", "write"), the floor of the sibling
    // project-create route, and refuses a project-scoped key.
    //
    // PROJEXA-BUILD-002 WP-15 (2026-09-27): +1 mutating route file --
    // v1/projexa/scheduler-proposals/[id]/approve/route.ts's POST (approve a folder proposal a schedule prepared and make the project).
    // Grep-visible PROTECTED, not exempted and not a known gap: it calls requireAuthOrApiKey() then requireRoleOrScope(ctx, "member",
    // "write"), refuses a project-scoped key, and the service refuses anyone but the proposal's own owner (their connection reads the file).
    expect(mutating.length).toBe(906) // +5 Phase 2 EXC-ITEM exception-capture and roster-link POST routes (v1/projexa/exceptions/{progress-drawing,vendor-dispute,customer-complaint,customer-approval}, v1/projexa/labour-roster/link-employee; all grep-visible PROTECTED via requireRoleOrScope),  +2 PROJEXA client-log v1/projexa/client-logs POST (requireRoleOrScope viewer+write) and issues/[id] PATCH (admin+write), both grep-visible, +1 Sumeet R-100 construction/boq/[id]/baseline POST (confirm a BOQ baseline; requireRoleOrScope manager+write, grep-visible), +2 "Connect your AI" v1/projexa/own-ai (PUT/DELETE: personal scope any member, organisation scope owner/admin via requireRole) and own-ai/shares (POST, requireRoleOrScope member+write), +1 +1 PROJEXA gap-closure P6 v1/projexa/internal-ai-allowance PUT (owner/admin only; requireRoleOrScope), +1 BUILD-001 U-37 projects/from-document POST, +2 BUILD-001 U-29 v1/projexa/projects/[id]/approvals POST and paste-back POST (both role-gated with requireRoleOrScope), +1 BUILD-001 U-40 scheduler-bridge/run, +35 WO-DPDP-001 dpdp/* mutating routes, +7 WO-DPDP-002/003/004 dpdp/* mutating routes, +2 Sumeet #2 milestones routes, +2 Sumeet #3 billing-claims routes, +1 WO-DPDP-005/007 task-link/[token], +1 AI-link follow-up tasks/[id] PATCH
    expect(protectedCount).toBe(660) // +5 Phase 2 EXC-ITEM capture routes (requireRoleOrScope), +2 client-logs POST/PATCH (requireRoleOrScope), +1 Sumeet R-100 construction/boq/[id]/baseline POST (requireRoleOrScope manager+write), +2 "Connect your AI" own-ai (requireRole) and own-ai/shares (requireRoleOrScope), both grep-visible, +1 +1 BUILD-001 U-37 projects/from-document POST (requireRoleOrScope, grep-visible), +2 BUILD-001 U-29 approvals POST and paste-back POST (requireRoleOrScope, grep-visible); +12 R75P2P5-G7 (FINAL) real requireRole() gates -- closes the entire authz-gap sweep, 0 KNOWN_OPEN_GAPS remain; +1 R80 BOQ header PATCH; +1 R85A3 P6 cost-visibility config PATCH; +2 R85A3 P7 Excel round-trip diff/apply POSTs; +4 R85 A3v4 Phase 10 boq-scenarios routes; +2 Sumeet #2 milestones routes; +2 Sumeet #3 billing-claims routes; +1 AI-link follow-up tasks/[id] PATCH
    expect(EXEMPT_ROUTES.length).toBe(246) // +1 BUILD-001 U-40 scheduler-bridge/run (INTERNAL_SECRET), +7 R75P2P5-G2 CRM service-layer gates // +2 R75P2P5-G8 training/enrollments ownership-check fixes not visible to the requireRole() grep // +1 R-C17 resend-inbound webhook (Svix-signature-gated, INTERNAL_SECRET) // +35 WO-DPDP-001 dpdp/* routes (29 SERVICE_LAYER_GATED, 4 TOKEN_SCOPED, 2 PUBLIC_BY_DESIGN) // +7 WO-DPDP-002/003/004 dpdp/* routes (all SERVICE_LAYER_GATED) // +1 WO-DPDP-005/007 task-link/[token] (TOKEN_SCOPED)
    expect(KNOWN_OPEN_GAPS.length).toBe(0)
    expect(protectedCount + EXEMPT_ROUTES.length + KNOWN_OPEN_GAPS.length).toBe(mutating.length)
  })
})
