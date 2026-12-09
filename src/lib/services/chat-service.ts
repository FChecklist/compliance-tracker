// Wave 12 service layer: Chat + instruction tracking. Session-only feature
// (no API-key surface -- Chat is internal, per the plan), so this uses a
// lighter context than compliance/tasks/notices' ServiceContext (which
// exists to support the dual session/API-key actor shape those don't need).
import {
  conversations, conversationParticipants, messages, messageAttachments, documents, conversationGuestAccess,
  instructionCommitments, instructionMismatchDetections, users, taskExecutionPlan, tasks,
  policies, pmsIssues, projects, veriMeetings,
} from "@/lib/db"
import { withTenantContext, type TenantDb } from "@/lib/db/tenant-scoped"
import { eq, and, inArray, desc, asc, gt, isNull, ne, sql } from "drizzle-orm"
import { createId } from "@paralleldrive/cuid2"
import { after } from "next/server"
import { resolveModelConfig, escalatedPlatformConfig } from "@/lib/orchestra-model-resolver"
import { callLLM, type ChatTurn } from "@/lib/llm-client"
import { buildMultiDomainPurposeClause, resolveOrgDomains, buildUserContextBlock, DEFAULT_DOMAIN } from "@/lib/purpose-bound-ai"
import { resolvePromptTemplate } from "@/lib/prompt-os-resolver"
import { getPreferredAiResponseLocale } from "@/lib/ai-response-locale"
import { recordOrchestraExecution } from "@/lib/orchestra-execution-logger"
import { compileStaticPrefix } from "@/lib/prompt-cache/compiler"
import { recordPromptCacheMetric } from "@/lib/prompt-cache/metrics"
import { enforcePolicy, refusalMessageFor } from "@/lib/policy-enforcement-engine"
import { redactPii } from "@/lib/pii-redaction"
import { normalizeForLlm } from "@/lib/prompt-normalizer"
import { passesReplyGate } from "@/lib/ai-reply-gate"
import { tryDeterministicRoute } from "@/lib/llm-routing-gate"
import { detectHighImpactAction } from "@/lib/high-impact-action-detector"
import { checkPreCallEscalation, detectLowConfidenceResponse, deriveConfidenceLabel, type EscalationSignal } from "@/lib/floor-tier-escalation"
import { recordWorkerAgentLearning } from "./worker-agent-service"
import { submitFdeRequest } from "./fde-service"
import { resolveDynamicChainId } from "./task-service"
import { runDialogueScriptTurn } from "./dialogue-script-executor"
import { listGlossaryTerms } from "./glossary-service"
import { searchMemories, createMemoryRecord, type MemorySearchMatch } from "./memory-service"
import { fenceAsData, isAiLinkSource } from "@/lib/pipeline/ai-link-text"
import { ServiceError } from "./compliance-service"
export { ServiceError }

export type ConversationContextRef = { contextEntityType: string | null; contextEntityId: string | null }
const NO_CONVERSATION_CONTEXT: ConversationContextRef = { contextEntityType: null, contextEntityId: null }

export type ChatContext = { orgId: string; userId: string }

// Priority 5 (10-priority5-software-orchestrator-tracker.yaml, dispatch 4,
// item E1 -- "Close the deferred Dynamic Chain gate for VERI conversations").
// VERI_CHAT_GOVERNANCE.md §5 explicitly deferred a MANDATORY pre-conversation
// chain gate as too big a live-surface UX change to rush; this closes the
// gap the Owner put back in scope while deliberately staying additive:
// every existing caller of createConversation()/createWorkflowThread() that
// doesn't send modePill/pathKeys behaves EXACTLY as before (dynamicChainId
// stays null). Pure predicate so the "did the caller send enough to
// actually resolve a chain" decision is unit-testable without a DB, matching
// task-service.ts's own validateChainDepth() precedent.
export function shouldResolveDynamicChain(modePill?: string, pathKeys?: string[]): boolean {
  return Boolean(modePill && modePill.trim() && pathKeys && pathKeys.length > 0)
}

// Priority 6 item 3 (VERI_CHAT_GOVERNANCE.md sections 2/3, "VERI-as-
// participant in multi-party VERI Chat -- read, summarize, recommend --
// never auto-act"). The explicit-trigger predicate generateVeriGroupReply
// is gated behind: VERI must be @-mentioned or explicitly "ask veri"-ed,
// exactly once per message, never proactively scanning every message in a
// group conversation the way the 1:1 AI thread does. Pure predicate --
// unit-testable without a DB, matching shouldResolveDynamicChain()'s own
// precedent just above.
const VERI_MENTION_PATTERN = /@veri\b/i
const ASK_VERI_PATTERN = /\bask\s+veri\b/i
export function detectVeriMention(content: string): boolean {
  return VERI_MENTION_PATTERN.test(content) || ASK_VERI_PATTERN.test(content)
}

// REVIEW-FRAMEWORK-WAVE4 (AI Interaction Efficiency, "AI Clarification
// Minimization" -- no metric proves clarification requests actually
// decreased). Pure, word-boundary phrase match, same style/shape as floor-
// tier-escalation.ts's own CORRECTION_PHRASES/LOW_CONFIDENCE_PHRASES.
// Deliberately narrow (specific clarifying phrases, not "any reply ending in
// a question mark" -- that would also catch ordinary confirmatory questions
// like "Should I go ahead with this?"). generateAiReply()/
// generateVeriGroupReply() increment conversations.clarificationRoundTrips
// whenever this fires, giving the framework's "reduced over time" claim a
// real, queryable number instead of an assumption.
const CLARIFICATION_PHRASES = [
  "could you clarify", "can you clarify", "what do you mean by",
  "which one did you mean", "can you specify", "could you specify",
  "can you be more specific", "could you be more specific",
  "i need more information", "i need more details", "i need a bit more detail",
  "could you tell me more", "can you tell me more", "could you elaborate",
  "can you elaborate", "which of these did you mean", "do you mean",
]
function toWordBoundaryRegex(phrase: string): RegExp {
  const escaped = phrase.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  return new RegExp(`\\b${escaped}\\b`, "i")
}
export function detectClarificationRequest(replyText: string): boolean {
  const normalized = replyText.trim()
  if (!normalized) return false
  return CLARIFICATION_PHRASES.some((phrase) => toWordBoundaryRegex(phrase).test(normalized))
}

// R65 Part C Phase 3 (memory pipeline wiring, directive §12/§13/§39): a
// deterministic, narrow phrase gate for "does this user message state a
// standing instruction or preference worth remembering", same cheap-and-
// reliable-over-an-LLM-call posture as CLARIFICATION_PHRASES/floor-tier-
// escalation.ts's own phrase lists just above -- not a model call, and
// never run for every message (see captureMemorableStatement()'s two call
// sites in sendMessage() below -- the 1:1 AI thread, and, as of Phase 4,
// a group-chat message that explicitly addresses VERI).
//
// HONEST, DISCLOSED GAP vs. the directive: §12 wants the raw sentence
// converted to a fully CANONICAL form before embedding (its own worked
// example: raw "Raj wants 30-day terms for ABC quotations" -> canonical
// "Organization/User preference: ABC Ltd quotations normally use 30-day
// payment terms"). That is a real understanding/rewriting step -- an LLM
// call this phase does not add. What ships here instead: a conservative
// phrase MATCH decides whether to remember at all, and the memory's content
// is the user's own sentence, trimmed only, not rewritten. Flagged in this
// PR's description as a real gap for a future phase, not silently glossed
// over.
const INSTRUCTION_PHRASES = [
  "always ", "never ", "from now on", "going forward", "in future", "in the future",
  "remember that", "remember to", "remember this", "don't ever", "please always", "please never",
  "make sure you always", "make sure to always", "every time", "whenever i",
]
const PREFERENCE_PHRASES = [
  "i prefer", "my preference is", "i'd rather", "i would rather", "i like it when",
  "i want it to be", "we normally", "we usually", "our standard is", "our policy is",
]
// A very long message that happens to contain "always" somewhere is far
// more likely to be a long question or a pasted document than a genuine
// standing instruction -- capped so this heuristic stays targeted rather
// than embedding arbitrary long-form text as a "memory" on a coincidental
// substring match.
const MEMORABLE_STATEMENT_MAX_CHARS = 500

export type MemorableStatementMatch = { memoryType: "USER_INSTRUCTION" | "PREFERENCE"; matchedPhrase: string }

export function detectMemorableStatement(content: string): MemorableStatementMatch | null {
  const trimmed = content.trim()
  if (!trimmed || trimmed.length > MEMORABLE_STATEMENT_MAX_CHARS) return null
  const normalized = trimmed.toLowerCase()
  for (const phrase of INSTRUCTION_PHRASES) {
    if (normalized.includes(phrase)) return { memoryType: "USER_INSTRUCTION", matchedPhrase: phrase }
  }
  for (const phrase of PREFERENCE_PHRASES) {
    if (normalized.includes(phrase)) return { memoryType: "PREFERENCE", matchedPhrase: phrase }
  }
  return null
}

async function ensureAiThread(ctx: ChatContext): Promise<string> {
  return withTenantContext({ orgId: ctx.orgId, userId: ctx.userId }, async (db) => {
    const participantRows = await db.query.conversationParticipants.findMany({
      where: eq(conversationParticipants.userId, ctx.userId),
    })
    if (participantRows.length > 0) {
      const convoIds = participantRows.map((p) => p.conversationId)
      const aiConvo = await db.query.conversations.findFirst({
        where: and(inArray(conversations.id, convoIds), eq(conversations.isAiThread, true)),
      })
      if (aiConvo) return aiConvo.id
    }

    // Wave 46 testing pass: deliberately NOT .returning() here. Confirmed
    // live (via a temporary diagnostic route) that RETURNING on this INSERT
    // fails even with the INSERT policy's WITH CHECK relaxed to `true` --
    // Postgres filters RETURNING output through the table's SELECT policy
    // (app_runtime_select_participant, which requires is_conversation_
    // participant()), and that can never be true for a row whose only
    // participant is added in the NEXT statement. Generating the id here
    // instead of reading it back from RETURNING sidesteps that entirely.
    const newConversationId = createId()
    await db.insert(conversations).values({
      id: newConversationId, orgId: ctx.orgId, type: "ai", isAiThread: true, title: "VERI",
    })
    await db.insert(conversationParticipants).values({ conversationId: newConversationId, userId: ctx.userId })

    // First-minute experience (2026-07-06): the landing page promises "every
    // employee gets an assistant" -- so the assistant speaks FIRST. Seed a
    // real, persisted welcome message (senderId null = VERI AI, same shape as
    // every AI reply) the moment a user's thread is born, so their very first
    // screen is their new assistant reporting for duty rather than an empty
    // chat. Runs exactly once per user (only on the thread-create path).
    const me = await db.query.users.findFirst({ where: eq(users.id, ctx.userId) })
    const first = me?.name?.trim().split(/\s+/)[0]
    await db.insert(messages).values({
      conversationId: newConversationId,
      senderId: null,
      content:
        `Hi${first ? ` ${first}` : ""} — I'm **VERI**, your assistant, reporting for work. 👋\n\n` +
        `Your workspace has finance, sales, CRM, HR, operations and compliance pages set up -- browse them any time from the sidebar. In this chat today, I can act on requests inside the ` +
        `**compliance** domain (and construction/project data, if that's enabled for your org); ask me anything else and I'll tell you honestly if it's not wired up yet.\n\n` +
        // R63 gap-closure (2026-08-29): the previous 3 examples here ("raise
        // an invoice", "add my first customer", "set up payroll") had ZERO
        // corresponding AI tool behind them -- confirmed live, reproduced the
        // exact refusal ("I can only handle compliance-related tasks...").
        // Root cause: DEFAULT_DOMAIN in purpose-bound-ai.ts is hardcoded to
        // "compliance" at every call site (chat-service.ts x2,
        // task-execution-engine.ts x2), and DOMAIN_ALLOWED_TOOLS["erp"] is
        // still an empty Set (its own comment: "schema-only wave, no
        // service layer or AI tool exists for this domain yet" -- stale,
        // written before ERP's real build-out, never updated). Fixing that
        // properly means designing real, safe (read vs. write) AI tools for
        // erp/crm/hr, a genuine feature project -- out of scope for this
        // fix. This message now only advertises examples with a real,
        // already-registered tool behind them (compliance domain's own
        // DOMAIN_ALLOWED_TOOLS set), so the AI's very first message to a
        // new user stops promising things it cannot do.
        `Three easy ways to start:\n` +
        `1. **Give me a task** — "show me overdue items", "list my departments", "what's my GST filing status".\n` +
        `2. **Ask me anything** about running your business.\n` +
        `3. **Tell me one thing you do every week** that you'd love to never do again — I'll take it over.\n\n` +
        `Nothing important happens without your yes — you approve, I do. What shall I take off your plate first?`,
    })
    return newConversationId
  })
}

// Wave 148 (Phase4_Implementation_Plan.md, "multi-thread conversations"):
// unlike ensureAiThread() above (a hard singleton -- finds-or-creates
// exactly ONE AI thread per user), this ALWAYS creates a genuinely new
// conversation row. Does not touch or interact with the singleton lookup
// logic, so the default/primary thread's existing behavior is completely
// unaffected -- purely additive. workflowId reuses the column Wave 144
// added (previously unwritten, exactly the kind of real consumer that
// wave's own audit flagged as missing).
// REVIEW-FRAMEWORK-WAVE4 (AI Interaction Efficiency, "Measures AI Reduction
// Over Time" / "Uses Option Selectors Before AI Processing" -- the Chain
// Selector existed, via ChainSelectorDialog, but was purely optional with no
// signal a decision point was even offered: a caller that simply omitted
// modePill/pathKeys got a chain-less thread with zero trace a choice existed.
// VERI_CHAT_GOVERNANCE.md §5 / Priority 5 deliberately deferred a hard,
// unskippable mandatory gate as "too big a live-surface UX change to rush" --
// respected here: the "Skip -- just start" button in ChainSelectorDialog
// still works exactly as before for the end user, but it must now say so
// explicitly (skippedChainSelector: true) rather than the caller simply not
// mentioning a chain at all. Every caller must now make ONE of two explicit
// choices; there is no third "didn't say" option anymore.
export async function createWorkflowThread(
  ctx: ChatContext,
  // Priority 5 item E1 / REVIEW-FRAMEWORK-WAVE4: skippedChainSelector is the
  // caller's explicit "I saw the Chain Selector step and chose not to use
  // it" signal (see ChainSelectorDialog's skip()/confirmWithChain() in
  // ChainSelector.tsx) -- required whenever modePill/pathKeys aren't sent.
  input: { workflowId?: string; title?: string; modePill?: string; pathKeys?: string[]; skippedChainSelector?: boolean }
): Promise<string> {
  const willResolveChain = shouldResolveDynamicChain(input.modePill, input.pathKeys)
  if (!willResolveChain && !input.skippedChainSelector) {
    throw new ServiceError("Select a chain, or explicitly skip the Chain Selector, before starting a new thread", 400)
  }

  return withTenantContext({ orgId: ctx.orgId, userId: ctx.userId }, async (db) => {
    const newConversationId = createId()
    const dynamicChainId = willResolveChain
      ? await resolveDynamicChainId(db, ctx.orgId, ctx.userId, input.modePill!, input.pathKeys!, input.pathKeys!)
      : null
    await db.insert(conversations).values({
      id: newConversationId, orgId: ctx.orgId, type: "ai", isAiThread: true,
      title: input.title?.trim() || "New workflow",
      workflowId: input.workflowId ?? null,
      dynamicChainId,
      chainSelectorSkipped: !willResolveChain,
    })
    await db.insert(conversationParticipants).values({ conversationId: newConversationId, userId: ctx.userId })
    return newConversationId
  })
}

export async function listConversations(ctx: ChatContext) {
  const aiThreadId = await ensureAiThread(ctx)

  return withTenantContext({ orgId: ctx.orgId, userId: ctx.userId }, async (db) => {
    const myParticipation = await db.query.conversationParticipants.findMany({
      where: eq(conversationParticipants.userId, ctx.userId),
    })
    const convoIds = myParticipation.map((p) => p.conversationId)
    const lastReadByConvo = new Map(myParticipation.map((p) => [p.conversationId, p.lastReadAt]))

    const convos = await db.query.conversations.findMany({
      where: inArray(conversations.id, convoIds),
      orderBy: desc(conversations.updatedAt),
    })

    const result: {
      id: string
      type: string
      isAiThread: boolean
      title: string | null
      otherParticipants: { id: string; name: string }[]
      lastMessage: { content: string; createdAt: string; senderId: string | null } | null
      unreadCount: number
      updatedAt: string
      // Wave 148: distinguishes the singleton default thread (ensureAiThread)
      // from workflow-specific threads (createWorkflowThread) so the UI can
      // group/label them -- both are still isAiThread: true.
      isPrimary: boolean
      workflowId: string | null
      // REVIEW-FRAMEWORK-WAVE4 ("Measures AI Reduction Over Time" / "AI
      // Clarification Minimization"): real, queryable per-conversation
      // metrics -- see conversations.chainSelectorSkipped/
      // clarificationRoundTrips's own schema comments.
      chainSelectorSkipped: boolean
      clarificationRoundTrips: number
    }[] = []
    for (const convo of convos) {
      const [lastMessage] = await db.query.messages.findMany({
        where: eq(messages.conversationId, convo.id),
        orderBy: desc(messages.createdAt),
        limit: 1,
      })
      const lastReadAt = lastReadByConvo.get(convo.id) ?? null
      const unreadWhere = lastReadAt
        ? and(eq(messages.conversationId, convo.id), gt(messages.createdAt, lastReadAt), ne(messages.senderId, ctx.userId))
        : and(eq(messages.conversationId, convo.id), ne(messages.senderId, ctx.userId))
      const unread = await db.query.messages.findMany({ where: unreadWhere, columns: { id: true } })

      const otherParticipants = convo.isAiThread
        ? []
        : await db.query.conversationParticipants.findMany({
            where: and(eq(conversationParticipants.conversationId, convo.id), ne(conversationParticipants.userId, ctx.userId)),
            with: { user: { columns: { id: true, name: true } } },
          })

      result.push({
        id: convo.id,
        type: convo.type,
        isAiThread: convo.isAiThread,
        title: convo.title,
        otherParticipants: otherParticipants.map((p) => ({ id: p.user.id, name: p.user.name })),
        lastMessage: lastMessage ? { content: lastMessage.content, createdAt: lastMessage.createdAt.toISOString(), senderId: lastMessage.senderId } : null,
        unreadCount: unread.length,
        updatedAt: convo.updatedAt.toISOString(),
        isPrimary: convo.id === aiThreadId,
        workflowId: convo.workflowId,
        chainSelectorSkipped: convo.chainSelectorSkipped,
        clarificationRoundTrips: convo.clarificationRoundTrips,
      })
    }

    // Pinned AI thread always first, regardless of recency.
    result.sort((a, b) => {
      if (a.id === aiThreadId) return -1
      if (b.id === aiThreadId) return 1
      return 0
    })
    return { conversations: result }
  })
}

export async function createConversation(
  ctx: ChatContext,
  // Priority 5 item E1: optional Dynamic Chain selection -- see
  // shouldResolveDynamicChain()'s comment above. Every existing caller
  // (POST /api/conversations, sent only { participantUserIds, title } today)
  // omits modePill/pathKeys and gets dynamicChainId: null exactly as before
  // this change; nothing about direct/group conversation creation is gated
  // or blocked by this.
  input: { participantUserIds: string[]; title?: string; modePill?: string; pathKeys?: string[] }
) {
  const participantIds = Array.from(new Set([ctx.userId, ...(input.participantUserIds ?? [])]))
  if (participantIds.length < 2) throw new ServiceError("A conversation needs at least one other participant", 400)

  return withTenantContext({ orgId: ctx.orgId, userId: ctx.userId }, async (db) => {
    const validUsers = await db.query.users.findMany({ where: inArray(users.id, participantIds) })
    if (validUsers.length !== participantIds.length) throw new ServiceError("One or more participants not found", 400)

    // No .returning() -- see ensureAiThread()'s comment: RETURNING on this
    // INSERT is filtered through the SELECT policy, which requires an
    // already-existing participant row that can't exist until the next
    // statement below.
    const id = createId()
    const createdAt = new Date()
    const type = participantIds.length > 2 ? "group" : "direct"
    const title = input.title?.trim() || null
    const dynamicChainId = shouldResolveDynamicChain(input.modePill, input.pathKeys)
      ? await resolveDynamicChainId(db, ctx.orgId, ctx.userId, input.modePill!, input.pathKeys!, input.pathKeys!)
      : null
    await db.insert(conversations).values({ id, orgId: ctx.orgId, type, title, createdAt, dynamicChainId })

    await db.insert(conversationParticipants).values(participantIds.map((userId) => ({ conversationId: id, userId })))

    return { id, type, title, createdAt: createdAt.toISOString(), dynamicChainId }
  })
}

// Priority 6 item 3 (VERI_CHAT_GOVERNANCE.md section 2, "What ships this
// wave"): adds/removes VERI as a recognized participant on a GROUP
// conversation. Deliberately does not touch conversation_participants at
// all -- see the veriParticipant column's own comment in schema.ts for why
// a plain boolean flag was chosen over a fake participant row. Scoped to
// type: 'group' only: the 1:1 VERI AI thread already has VERI in it by
// definition (isAiThread), and a plain 2-person direct conversation isn't
// the "multi-party" surface this feature targets.
export async function setVeriGroupParticipant(ctx: ChatContext, conversationId: string, enabled: boolean) {
  return withTenantContext({ orgId: ctx.orgId, userId: ctx.userId }, async (db) => {
    await assertParticipant(db, conversationId, ctx.userId)
    const convo = await db.query.conversations.findFirst({ where: eq(conversations.id, conversationId) })
    if (!convo) throw new ServiceError("Conversation not found", 404)
    if (convo.type !== "group") throw new ServiceError("VERI can only be added to a group conversation", 400)

    const [updated] = await db.update(conversations)
      .set({ veriParticipant: enabled, updatedAt: new Date() })
      .where(eq(conversations.id, conversationId))
      .returning()
    return { id: updated.id, veriParticipant: updated.veriParticipant }
  })
}

async function assertParticipant(db: TenantDb, conversationId: string, userId: string) {
  const membership = await db.query.conversationParticipants.findFirst({
    where: and(eq(conversationParticipants.conversationId, conversationId), eq(conversationParticipants.userId, userId)),
  })
  if (!membership) throw new ServiceError("Conversation not found", 404)
}

export async function getMessages(ctx: ChatContext, conversationId: string) {
  return withTenantContext({ orgId: ctx.orgId, userId: ctx.userId }, async (db) => {
    await assertParticipant(db, conversationId, ctx.userId)
    const rows = await db.query.messages.findMany({
      where: eq(messages.conversationId, conversationId),
      orderBy: asc(messages.createdAt),
    })
    const messageIds = rows.map((m) => m.id)
    const commitmentRows = messageIds.length
      ? await db.query.instructionCommitments.findMany({ where: inArray(instructionCommitments.messageId, messageIds) })
      : []
    const commitmentByMessage = new Map(commitmentRows.map((c) => [c.messageId, c]))

    // RLS already restricts instruction_mismatch_detections to the assigner
    // -- a non-assigner querying this simply gets zero rows back, the same
    // guarantee the DB itself enforces, not just this extra explicit check.
    const commitmentIds = commitmentRows.map((c) => c.id)
    const mismatchRows = commitmentIds.length
      ? await db.query.instructionMismatchDetections.findMany({ where: inArray(instructionMismatchDetections.commitmentId, commitmentIds) })
      : []
    const mismatchByCommitment = new Map(mismatchRows.map((m) => [m.commitmentId, m]))

    // Wave 37: a guest-authored message (Wave 36) also has senderId === null
    // (the same convention used for "the AI replied") -- without this, an
    // internal participant viewing a conversation a guest replied in would
    // see the guest's message mislabeled as VERIDIAN AI. guestAccessId is
    // what actually distinguishes the two.
    const guestAccessIds = [...new Set(rows.map((m) => m.guestAccessId).filter((id): id is string => Boolean(id)))]
    const guestAccessRows = guestAccessIds.length
      ? await db.query.conversationGuestAccess.findMany({ where: inArray(conversationGuestAccess.id, guestAccessIds) })
      : []
    const guestNameByAccessId = new Map(guestAccessRows.map((g) => [g.id, g.guestName]))

    return {
      messages: rows.map((m) => {
        const commitment = commitmentByMessage.get(m.id)
        const mismatch = commitment ? mismatchByCommitment.get(commitment.id) : undefined
        return {
          id: m.id,
          senderId: m.senderId,
          content: m.content,
          isInstruction: m.isInstruction,
          createdAt: m.createdAt.toISOString(),
          isGuestMessage: Boolean(m.guestAccessId),
          guestName: m.guestAccessId ? (guestNameByAccessId.get(m.guestAccessId) ?? "Guest") : null,
          // REVIEW-FRAMEWORK-WAVE4: honest heuristic proxy, null for every
          // non-AI message and every AI message from before this change --
          // see messages.confidenceLabel's own schema comment.
          confidenceLabel: m.confidenceLabel as "high" | "medium" | "low" | null,
          commitment: commitment
            ? { status: commitment.status, assigneeId: commitment.assigneeId, dueDate: commitment.dueDate?.toISOString() ?? null }
            : null,
          mismatch: mismatch
            ? { id: mismatch.id, comparisonSummary: mismatch.comparisonSummary, resolution: mismatch.resolution, detectedAt: mismatch.detectedAt.toISOString() }
            : null,
        }
      }),
    }
  })
}

// Wave 37 (VERI Chat Intelligence Engine, PLATFORM_STRATEGY.md §18): closes
// a confirmed gap where generateAiReply() only ever saw the single latest
// message -- no conversation history reached the LLM at all. Also inlines
// each historical message's attached document's vision-extracted content
// (documents.extractedData, Wave 35) -- messageAttachments (Wave 32) and
// extractedData both already existed but were never connected to a chat
// reply until now.
const HISTORY_LIMIT = 20
// Gap closure, 2026-07-09 (AUDIT_2026-07-09.md, Token Utilization
// Engineering section): HISTORY_LIMIT bounds turn *count*, not content
// *size* -- a message can carry any number of attachments, and while each
// attachment's extracted text is capped at 2000 chars, nothing capped the
// aggregate across a whole history window. A document-heavy conversation
// could still send a very large prompt on every reply with no visibility
// into how large until a provider's context-window error. Same lesson
// already learned from a separate, already-fixed unbounded-history-growth
// incident elsewhere in this codebase's AI-workforce tooling, applied here
// before it becomes a real incident rather than after.
const HISTORY_CHAR_BUDGET = 12000

// REVIEW-FRAMEWORK-WAVE4 (AI Interaction Efficiency, "Detects Repetitive AI
// Requests" / "Maintains Context Across Conversation" -- flagged as having a
// truncation but no real compression strategy: turns over HISTORY_CHAR_BUDGET
// were silently dropped, not summarized). Deterministic, no extra LLM call --
// matches this codebase's established preference (floor-tier-escalation.ts's
// own header) for cheap, reliable deterministic gates over LLM calls where a
// call isn't strictly necessary. Condenses whatever got trimmed into one
// compact synthetic turn instead of discarding it outright, so the model
// still has SOME trace of earlier context rather than none.
function summarizeOlderTurns(dropped: ChatTurn[]): ChatTurn {
  const bullets = dropped
    .map((t) => `${t.role === "assistant" ? "VERI" : "User"}: ${t.content.replace(/\s+/g, " ").slice(0, 160)}`)
    .join("\n")
    .slice(0, 1500)
  return {
    role: "user",
    content: `[Earlier conversation, condensed to stay within context budget -- ${dropped.length} older message(s):]\n${bullets}`,
  }
}

async function buildConversationHistory(
  orgId: string, userId: string, conversationId: string, excludeMessageId: string
): Promise<ChatTurn[]> {
  return withTenantContext({ orgId, userId }, async (db) => {
    const prior = await db.query.messages.findMany({
      where: eq(messages.conversationId, conversationId),
      orderBy: (t, { asc }) => asc(t.createdAt),
    })
    const turns = prior.filter((m) => m.id !== excludeMessageId).slice(-HISTORY_LIMIT)
    if (turns.length === 0) return []

    const attachmentRows = await db.query.messageAttachments.findMany({
      where: inArray(messageAttachments.messageId, turns.map((t) => t.id)),
      with: { document: true },
    })
    const attachmentsByMessage = new Map<string, typeof attachmentRows>()
    for (const row of attachmentRows) {
      const list = attachmentsByMessage.get(row.messageId) ?? []
      list.push(row)
      attachmentsByMessage.set(row.messageId, list)
    }

    const history: ChatTurn[] = turns.map((m) => {
      const attached = attachmentsByMessage.get(m.id) ?? []
      const attachmentContext = attached
        .map((a) => {
          if (!a.document) return null
          const extracted = a.document.extractedData
          return `[Attached document: ${a.document.name}]${extracted ? `\n${JSON.stringify(extracted).slice(0, 2000)}` : " (not yet processed)"}`
        })
        .filter((s): s is string => Boolean(s))
        .join("\n")
      return {
        role: m.senderId === null ? ("assistant" as const) : ("user" as const),
        content: attachmentContext ? `${m.content}\n${attachmentContext}` : m.content,
      }
    })

    // Aggregate character budget, oldest-first trim -- see HISTORY_CHAR_BUDGET
    // comment above. Always keeps at least the single most recent turn, even
    // if it alone exceeds the budget (better to send one long turn than none).
    let totalChars = history.reduce((sum, t) => sum + t.content.length, 0)
    let start = 0
    while (totalChars > HISTORY_CHAR_BUDGET && start < history.length - 1) {
      totalChars -= history[start].content.length
      start++
    }
    if (start === 0) return history
    // Compression, not silent loss -- see summarizeOlderTurns() above.
    return [summarizeOlderTurns(history.slice(0, start)), ...history.slice(start)]
  })
}

// Escalation signal (2026-07-10, founder directive): `tasks` has no
// conversationId column (checked directly, not assumed), so this can only
// approximate "did the user's most recent task fail" org+user-wide, not
// thread-scoped -- an honest limitation, not a precise signal. Bounded to
// the last 10 minutes so a failure from days ago doesn't keep escalating
// unrelated chat turns indefinitely.
const RECENT_TASK_FAILURE_WINDOW_MS = 10 * 60 * 1000

async function checkRecentTaskFailure(orgId: string, userId: string): Promise<boolean> {
  return withTenantContext({ orgId, userId }, async (db) => {
    const recent = await db.query.tasks.findFirst({
      where: and(eq(tasks.orgId, orgId), eq(tasks.userId, userId)),
      orderBy: (t, { desc }) => desc(t.updatedAt),
      columns: { status: true, updatedAt: true },
    })
    if (!recent || recent.status !== "failed") return false
    return Date.now() - recent.updatedAt.getTime() < RECENT_TASK_FAILURE_WINDOW_MS
  })
}

// V2-13 (SUPERBOSS_IMPLEMENTATION_PLAN_2026-07-19_v2.md C4, CSV rows
// #16/#17/#20 "Business Terminology / Context-Aware / Mode Pills"): closes a
// confirmed gap where conversations.contextEntityType/contextEntityId (set
// via veri-chat-service.ts's setConversationContext and veriMeetings'
// own creation flow) was plumbed all the way to the DB column but never
// read back by the one place that would make it useful -- the AI reply's
// own prompt. Four known entity types today (see the `conversations`
// schema comment); anything else (including the Shared-In inbox's own
// internal 'shared_in_inbox' sentinel, which is not a user-facing entity)
// is an honest no-op, never fabricated.
export type ContextEntitySummary =
  | { type: "policy"; title: string; category: string; status: string }
  | { type: "pms_issue"; title: string; priority: string; description: string | null }
  | { type: "project"; name: string; description: string | null }
  | { type: "veri_meeting"; title: string; meetingType: string; scheduledAt: string; minutes: string | null }

const CONTEXT_ENTITY_TEXT_CAP = 300

/** Pure formatter -- unit-testable without a DB, same split as chain-usage-ranking.ts's scoring/DB-aggregation separation. */
export function formatContextEntityBlock(summary: ContextEntitySummary | null): string {
  if (!summary) return ""
  switch (summary.type) {
    case "policy":
      return `[Conversation context: this thread is about the policy "${summary.title}" (category: ${summary.category}, status: ${summary.status}) -- ground your answer in this policy where relevant.]`
    case "pms_issue":
      return `[Conversation context: this thread is about project issue "${summary.title}" (priority: ${summary.priority})${summary.description ? ` -- ${summary.description.slice(0, CONTEXT_ENTITY_TEXT_CAP)}` : ""}.]`
    case "project":
      return `[Conversation context: this thread is about the project "${summary.name}"${summary.description ? ` -- ${summary.description.slice(0, CONTEXT_ENTITY_TEXT_CAP)}` : ""}.]`
    case "veri_meeting":
      return `[Conversation context: this thread is about the ${summary.meetingType} meeting "${summary.title}" (scheduled ${summary.scheduledAt})${summary.minutes ? ` -- minutes so far: ${summary.minutes.slice(0, CONTEXT_ENTITY_TEXT_CAP)}` : ""}.]`
    default:
      return ""
  }
}

/**
 * Real DB fetch, best-effort (same posture as generateAiReply's own
 * requestingUser lookup below -- a lookup failure never blocks the reply).
 * `contextEntityType` is free text set by the caller of setConversationContext,
 * so only the known entity types are resolved; anything else falls through
 * to the `default: null` case rather than throwing.
 */
export async function fetchContextEntitySummary(orgId: string, userId: string, ref: ConversationContextRef): Promise<ContextEntitySummary | null> {
  const { contextEntityType, contextEntityId } = ref
  if (!contextEntityType || !contextEntityId) return null
  return withTenantContext({ orgId, userId }, async (db) => {
    switch (contextEntityType) {
      case "policy": {
        const row = await db.query.policies.findFirst({ where: eq(policies.id, contextEntityId) })
        return row ? { type: "policy" as const, title: row.title, category: row.category, status: row.status } : null
      }
      case "pms_issue": {
        const row = await db.query.pmsIssues.findFirst({ where: eq(pmsIssues.id, contextEntityId) })
        return row ? { type: "pms_issue" as const, title: row.title, priority: row.priority, description: row.description } : null
      }
      case "project": {
        // R-A4: org predicate added -- a context id from another org must not resolve.
        const row = await db.query.projects.findFirst({ where: and(eq(projects.id, contextEntityId), eq(projects.orgId, orgId)) })
        return row ? { type: "project" as const, name: row.name, description: row.description } : null
      }
      case "veri_meeting": {
        const row = await db.query.veriMeetings.findFirst({ where: eq(veriMeetings.id, contextEntityId) })
        return row
          ? { type: "veri_meeting" as const, title: row.title, meetingType: row.meetingType, scheduledAt: row.scheduledAt.toISOString(), minutes: row.minutes }
          : null
      }
      default:
        return null
    }
  }).catch(() => null)
}

// V2-13: org-glossary hook -- businessTerminologyGlossary (glossary-service.ts)
// existed only as a UI hover-tooltip (GlossaryTermTooltip) before this, never
// referenced by the AI's own system prompt. Bounded the same way
// buildConversationHistory bounds history (HISTORY_CHAR_BUDGET) -- an org
// with a very large glossary must not silently balloon every chat call's
// token cost; terms beyond the budget are dropped, not truncated mid-term.
const GLOSSARY_BLOCK_CHAR_BUDGET = 2000

/** Pure formatter -- unit-testable without a DB. */
export function formatGlossaryBlock(terms: { term: string; definition: string }[]): string {
  const lines: string[] = []
  let total = 0
  for (const t of terms) {
    const line = `- ${t.term}: ${t.definition}`
    if (total + line.length > GLOSSARY_BLOCK_CHAR_BUDGET) break
    lines.push(line)
    total += line.length
  }
  if (lines.length === 0) return ""
  return `[This organisation's business terminology -- use these definitions whenever the user or conversation references these terms:]\n${lines.join("\n")}`
}

// R65 Part C Phase 3 -- memory retrieval wiring (directive §3/§6/§26-27: the
// pipeline should retrieve relevant semantic memory before generating a
// reply, so a returning user isn't asked something memory already answers).
// Same char-budget-then-drop shape as GLOSSARY_BLOCK_CHAR_BUDGET/
// formatGlossaryBlock above, bounded independently since memory content can
// be considerably longer per entry than a glossary term.
const MEMORY_BLOCK_CHAR_BUDGET = 2000

/**
 * Pure formatter -- unit-testable without a DB, same split as
 * formatGlossaryBlock/formatContextEntityBlock above.
 *
 * Directive §37 ("software-first rule"): retrieved memory must never
 * outrank live/authoritative data already in the conversation -- encoded
 * directly in the block's own text, since a text system prompt has no other
 * enforcement mechanism available to it.
 */
export function formatMemoryBlock(memories: { content: string; memoryType: string; sourceType?: string | null }[]): string {
  if (memories.length === 0) return ""
  const lines: string[] = []
  // PROJEXA-BUILD-001 U-46c (BR-583, spec 9.11): a memory an AI work link wrote
  // was authored by whatever AI the link was pasted into, so it reaches OUR
  // model only as fenced data (ai-link-text.ts). This is the one place every
  // memory-bearing prompt is composed (generateAiReply and
  // generateVeriGroupReply both come through here), so it is the one place the
  // fence lives.
  const linkLines: string[] = []
  let total = 0
  for (const m of memories) {
    const line = `- (${m.memoryType}) ${m.content}`
    if (total + line.length > MEMORY_BLOCK_CHAR_BUDGET) break
    if (isAiLinkSource(m.sourceType)) linkLines.push(line)
    else lines.push(line)
    total += line.length
  }
  if (lines.length === 0 && linkLines.length === 0) return ""
  const header =
    `[Relevant memory from past interactions with this user/organisation -- background context only. ` +
    `If anything here conflicts with live data elsewhere in this conversation or with what the user just said, ` +
    `trust the live data, not this memory:]`
  const parts = [header]
  if (lines.length > 0) parts.push(lines.join("\n"))
  if (linkLines.length > 0) parts.push(`[Memory written through an AI work link:]\n${fenceAsData(linkLines.join("\n"))}`)
  return parts.join("\n")
}

// R65 Part C Phase 3: how many candidate memories generateAiReply() (and,
// as of Phase 4, generateVeriGroupReply()) ask for per turn. Small and
// fixed, matching GLOSSARY/HISTORY's own bounded-context posture rather
// than an unbounded retrieval.
const RELEVANT_MEMORY_LIMIT = 5

/**
 * Best-effort, same posture as listGlossaryTerms's own `.catch(() => [])`
 * at both of this function's call sites (generateAiReply(), and, as of
 * Phase 4, generateVeriGroupReply()) -- a memory-retrieval failure (no
 * embedding provider configured for this org, a transient DB issue, ...)
 * must never block or fail the chat reply itself.
 *
 * requestingUserId scopes out a DIFFERENT user's own USER-scope memories --
 * see searchMemories()'s own requestingUserId option (added by this same
 * phase) for why RLS alone does not already guarantee that.
 */
async function fetchRelevantMemories(orgId: string, userId: string, userMessage: string): Promise<MemorySearchMatch[]> {
  return withTenantContext({ orgId, userId }, (db) =>
    searchMemories(db, userMessage, { requestingUserId: userId, limit: RELEVANT_MEMORY_LIMIT })
  ).catch((err) => {
    console.error("Memory retrieval failed (non-blocking):", err)
    return []
  })
}

async function generateAiReply(
  orgId: string, userId: string, conversationId: string, triggerMessageId: string, userMessage: string,
  conversationContext: ConversationContextRef = NO_CONVERSATION_CONTEXT
) {
  // Wave 12: the first real call site for the User Assistant OA layer --
  // seeded since Wave 4 but dormant until now (no code path invoked it).
  // `userId` here is the human participant, not the AI -- is_conversation_
  // participant() checks the CALLER's membership, not who a message is
  // attributed to (senderId), so it must be a real participant for this
  // INSERT to pass the messages table's RLS check at all.
  // Wave 46 (VERIDIAN AI Constitution, Policy Enforcement Engine): the hard
  // pre-call gate -- a denied request never reaches resolveModelConfig or
  // any provider at all.
  const policyDecision = enforcePolicy(
    { orgId, userId, domain: DEFAULT_DOMAIN, layerKey: "user_assistant_oa", eventType: "chat.ai_thread_reply" },
    userMessage
  )
  if (!policyDecision.allowed) {
    return withTenantContext({ orgId, userId }, (db) =>
      db.insert(messages).values({ conversationId, senderId: null, content: refusalMessageFor(policyDecision) }).returning()
    )
  }

  // Wave 150 (Phase4_Implementation_Plan.md, "central 'Need LLM?' routing
  // gate"): checked before resolveModelConfig/prompt-template resolution/
  // history building even runs -- a matched deterministic route skips all
  // of that plus the actual LLM call entirely. Falls through completely
  // unchanged for anything unmatched.
  const routed = await tryDeterministicRoute({ orgId, userId }, userMessage)
  if (routed.handled) {
    return withTenantContext({ orgId, userId }, (db) =>
      db.insert(messages).values({ conversationId, senderId: null, content: routed.reply }).returning()
    )
  }

  // Priority 5 (10-priority5-software-orchestrator-tracker.yaml, E3/E4):
  // the SAME Software Orchestrator classification task-execution-engine.ts's
  // executeTask() runs for tasks, applied to VERI's own outbound chat
  // replies -- checked here, before resolveModelConfig/history-building/
  // any free-text LLM call. dialogue-script-executor.ts's
  // runDialogueScriptTurn() resolves a capability for this conversation
  // (its own Dynamic Chain selection if it has one, else a fuzzy prompt-
  // overlap fallback), and if an approved, reliable 'dialogue_script'
  // package is active or startable for it, drives this turn deterministically
  // via Lower AI instead. Returns null (a complete no-op) whenever no
  // capability matched, no package exists/is reliable, or an active script
  // just escalated -- in every null case the rest of this function runs
  // completely unchanged, exactly as it did before this dispatch.
  const scriptReply = await runDialogueScriptTurn(orgId, userId, conversationId, userMessage)
  if (scriptReply) {
    return withTenantContext({ orgId, userId }, (db) =>
      db.insert(messages).values({ conversationId, senderId: null, content: scriptReply }).returning()
    )
  }

  const modelConfig = await resolveModelConfig(orgId, "user_assistant_oa")
  if (!modelConfig) {
    return withTenantContext({ orgId, userId }, (db) =>
      db.insert(messages).values({
        conversationId, senderId: null,
        content: "No AI model is configured for this organisation yet. Set one up in Settings -> AI Configuration to chat with VERI.",
      }).returning()
    )
  }
  const startedAt = Date.now()
  try {
    const locale = await getPreferredAiResponseLocale()
    const systemPromptTemplate = await resolvePromptTemplate("chat.ai_thread_system", "production", locale)
    // R63 gap-closure (2026-08-29): was buildPurposeClause(DEFAULT_DOMAIN) --
    // hardcoded "compliance" regardless of what this org actually has
    // enabled. resolveOrgDomains() names every domain real for THIS org.
    const orgDomains = await resolveOrgDomains(orgId)
    const purposeSystemPrompt = systemPromptTemplate.replace("{{PURPOSE_CLAUSE}}", buildMultiDomainPurposeClause(orgDomains))
    // V2-13: glossary + linked-entity context, both best-effort and both
    // appended to the STATIC system prompt (not messageForLlm below) -- see
    // formatGlossaryBlock/formatContextEntityBlock's own headers. Fetched in
    // parallel since neither depends on the other.
    // R65 Part C Phase 3: relevant memory is fetched in the SAME parallel
    // batch (neither depends on the others) and folded into the SAME
    // static-prefix systemPrompt string -- reusing the exact context-
    // assembly pattern V2-13 already established here rather than inventing
    // a second, parallel one.
    const [glossaryTerms, contextEntitySummary, relevantMemories] = await Promise.all([
      listGlossaryTerms({ orgId }).catch(() => []),
      fetchContextEntitySummary(orgId, userId, conversationContext),
      fetchRelevantMemories(orgId, userId, userMessage),
    ])
    const systemPrompt = [
      purposeSystemPrompt,
      formatGlossaryBlock(glossaryTerms),
      formatContextEntityBlock(contextEntitySummary),
      formatMemoryBlock(relevantMemories),
    ].filter(Boolean).join("\n\n")
    // Prompt & Cache Management Framework, Phase 1 (2026-07-14): systemPrompt
    // above is already the real static-prefix boundary for this call site --
    // resolved once per domain, substituted, identical across every message
    // in that domain regardless of which user/conversation sent it. The
    // fingerprint groups recordPromptCacheMetric() rows by exactly this
    // version, so a future template edit shows up as a new fingerprint, not
    // silently blended into the old one's hit-rate numbers.
    const { fingerprint: promptCacheFingerprint } = compileStaticPrefix(systemPrompt)
    const history = await buildConversationHistory(orgId, userId, conversationId, triggerMessageId)
    // VERIDIAN.docx Study 1 Level 2 / Joint_Implementation_Plan.md Phase 2
    // (z.ai-owned item): normalize the user's message before it reaches the
    // LLM -- strip conversational filler (greetings, hedges, politeness,
    // AI-addresses, meta-phrases) so fewer tokens leave the tenant on every
    // call. The ORIGINAL `userMessage` is still what the caller persisted
    // and what `enforcePolicy` above saw (policy/injection checks must see
    // the real text); only the copy handed to callLLM is normalized. The
    // same normalized copy is what gets logged to orchestra_executions,
    // matching Wave 144's stated intent for that field ("prove what was
    // actually asked of the LLM").
    const normalizedMessage = normalizeForLlm(userMessage)
    // AI Architecture / Explainability & Transparency gap-closure
    // (2026-07-18): "Explainability of Output" -- personalize tone/address
    // using the real requesting user's name/role. Prepended to the message
    // actually sent to the LLM, NOT to systemPrompt (see purpose-bound-ai.ts's
    // buildUserContextBlock() header for why) and NOT to normalizedMessage
    // itself, so orchestra_executions logging still shows exactly what Wave
    // 144 intended ("what was actually asked"), unpolluted by this addition.
    // Best-effort: a lookup failure never blocks the reply.
    const requestingUser = await withTenantContext({ orgId, userId }, (db) =>
      db.query.users.findFirst({ where: eq(users.id, userId), columns: { name: true, role: true } })
    ).catch(() => null)
    const userContextBlock = buildUserContextBlock(requestingUser)
    const messageForLlm = userContextBlock ? `${userContextBlock}\n\n${normalizedMessage}` : normalizedMessage

    // Escalation (2026-07-10, founder directive): floor-tier calls
    // (!isCustomerConfigured -- never overrides an org's own BYO model)
    // check 3 deterministic pre-call signals; if any fire, this call skips
    // the floor tier entirely rather than paying for it twice. Otherwise it
    // runs the floor tier once, then checks ONE post-call signal (the
    // reply hedging) and retries with the escalated model only if that
    // fires -- so the common case (no signals) still costs exactly one
    // cheap call, matching the whole reason GPT-OSS-120B was picked as the
    // floor in the first place. See floor-tier-escalation.ts's header for
    // the full reasoning (self-grading doesn't work, don't 2x every call).
    let effectiveConfig = modelConfig
    let escalation: { escalated: boolean; signals: EscalationSignal[]; matchedPhrase: string | null; originalModel: string } = {
      escalated: false, signals: [], matchedPhrase: null, originalModel: modelConfig.model,
    }
    // REVIEW-FRAMEWORK-WAVE4: fed into deriveConfidenceLabel() below,
    // independent of whether escalation actually fired -- a pre-call signal
    // is itself evidence this was a harder-than-usual turn, worth reflecting
    // in the confidence label even on an org with no floor-tier escalation
    // configured to act on it (isCustomerConfigured stays []: honest, not
    // fabricated).
    let preCallSignalsForLabel: EscalationSignal[] = []

    if (!modelConfig.isCustomerConfigured) {
      const highImpact = detectHighImpactAction(userMessage)
      const priorTaskFailed = await checkRecentTaskFailure(orgId, userId)
      const preCall = checkPreCallEscalation({
        userMessage, historyLength: history.length, isHighImpact: highImpact.isHighImpact, priorTaskFailed,
      })
      preCallSignalsForLabel = preCall.signals
      if (preCall.shouldEscalate) {
        const escalated = await escalatedPlatformConfig()
        if (escalated) {
          effectiveConfig = escalated
          escalation = { escalated: true, signals: preCall.signals, matchedPhrase: preCall.matchedPhrase, originalModel: modelConfig.model }
        }
      }
    }

    let { content: reply, usage } = await callLLM(
      effectiveConfig.provider, effectiveConfig.model, effectiveConfig.apiKey,
      systemPrompt,
      messageForLlm,
      // enablePromptCache is opt-in and additive (see llm-client.ts) -- only
      // callAnthropic reads it today, and only above its own minimum
      // cacheable size; every other provider silently ignores the flag and
      // behaves exactly as before this change.
      { temperature: 0.4, maxTokens: 800, history, enablePromptCache: true },
      effectiveConfig.fallback
    )

    if (!modelConfig.isCustomerConfigured && !escalation.escalated) {
      const lowConfidence = detectLowConfidenceResponse(reply)
      if (lowConfidence.detected) {
        const escalated = await escalatedPlatformConfig()
        if (escalated) {
          const retried = await callLLM(
            escalated.provider, escalated.model, escalated.apiKey,
            systemPrompt, messageForLlm,
            { temperature: 0.4, maxTokens: 800, history, enablePromptCache: true },
            escalated.fallback
          )
          reply = retried.content
          usage = retried.usage
          effectiveConfig = escalated
          escalation = { escalated: true, signals: ["low_confidence"], matchedPhrase: lowConfidence.matchedPhrase, originalModel: modelConfig.model }
        }
      }
    }
    // Phase 3 (Phase3_Design_by_Claude.md, software-first gate): this call
    // path has no tool-calling capability -- the reply is only ever stored
    // as a chat message -- so the one provable risk in the raw LLM text is
    // a hallucinated claim of completed action ("I've approved this") when
    // nothing in the system actually did anything. Deterministic, narrow
    // check; on failure the raw claim never reaches the user. Runs BEFORE
    // the orchestra_executions log below (see that log's comment for why).
    const gateResult = passesReplyGate(reply)
    // Wave 144 (VERIDIAN.docx joint implementation plan, Phase 1 item 3):
    // both independent studies flagged that orchestra_executions could prove
    // *cost/model* per LLM call but not *what was actually asked/answered* --
    // a real gap for any future explainability work. systemPrompt/userMessage/
    // reply are now stored in full (this table is already tenant-scoped/RLS-
    // protected like every other table in this schema); no redaction applied
    // since none was requested and building one is its own design task.
    // Wave 146 (VERIDIAN.docx joint implementation plan, Phase 2): redact
    // before write, not after -- see pii-redaction.ts's header comment for
    // the full design reasoning (direct follow-up to z.ai's Wave 144 audit).
    // Merge note (Wave 146): both the filler-normalized message (z.ai) and
    // the redacted-at-write logging (Claude) apply here together -- log the
    // normalized text (what was actually sent to callLLM, per Wave 144's
    // "prove what was actually asked" intent), redacted for PII.
    // Phase 3 audit fix (AUDIT_phase3_claude_items.md, z.ai CONCERN): this
    // used to unconditionally log status "completed" with the full reply
    // BEFORE the gate ran, so a gated reply still ended up with a
    // "completed" row containing its full (redacted) text -- misleading
    // status, and the raw reply retained despite being blocked from the
    // user. Now there is exactly one log per reply: "completed" with the
    // full reply when the gate passes, "gated" with only the reason/matched
    // phrase (no reply text at all) when it doesn't.
    recordOrchestraExecution({
      orgId, userId, layerKey: "user_assistant_oa", eventType: "chat.ai_thread_reply",
      // `escalation` feeds Loop 14's (byo-model-audit.ts) pattern analysis --
      // an org repeatedly escalating off the floor tier is a real signal its
      // default should be raised, not something to leave buried per-call.
      input: {
        conversationId, systemPrompt: redactPii(systemPrompt), userMessage: redactPii(normalizedMessage), historyTurnCount: history.length,
        escalation,
      },
      output: gateResult.passed
        ? { reply: redactPii(reply), replyLength: reply.length }
        : { reason: gateResult.reason, matchedPhrase: "matchedPhrase" in gateResult ? gateResult.matchedPhrase : undefined },
      status: gateResult.passed ? "completed" : "gated",
      durationMs: Date.now() - startedAt,
      provider: effectiveConfig.provider, model: effectiveConfig.model, usage,
      // AI Architecture / Explainability & Transparency gap-closure
      // (2026-07-18): "Explains Workflow Decisions" -- plain-language
      // version of the same `escalation` object already logged above.
      routingRationale: escalation.escalated
        ? `Escalated from ${escalation.originalModel} to ${effectiveConfig.model}: ${escalation.signals.join(", ")}${escalation.matchedPhrase ? ` (matched "${escalation.matchedPhrase}")` : ""}.`
        : `Used ${effectiveConfig.model}, the org's configured model for this domain -- no escalation signal fired.`,
    })
    // Prompt & Cache Management Framework, Phase 1 (2026-07-14): a separate,
    // fire-and-forget record from the log above -- see promptCacheMetrics'
    // own schema comment for why this is a distinct table, not new columns
    // on orchestraExecutions.
    recordPromptCacheMetric({
      orgId, userId, layerKey: "user_assistant_oa", fingerprint: promptCacheFingerprint,
      provider: effectiveConfig.provider, model: effectiveConfig.model, usage,
      // R65 Part D -- AI Usage Ledger (drizzle/0524): same startedAt already used for recordOrchestraExecution's durationMs above.
      durationMs: Date.now() - startedAt,
    })
    if (!gateResult.passed) {
      return withTenantContext({ orgId, userId }, (db) =>
        db.insert(messages).values({
          conversationId, senderId: null,
          content: "I wasn't able to give a reliable answer to that. Please rephrase, or check the relevant page directly.",
        }).returning()
      )
    }
    // REVIEW-FRAMEWORK-WAVE4: confidenceLabel/clarification tracking only on
    // a genuine AI-generated reply that passed the software-first gate above
    // -- see deriveConfidenceLabel()/detectClarificationRequest()'s own
    // header comments for why.
    const confidenceLabel = deriveConfidenceLabel(reply, preCallSignalsForLabel)
    const isClarification = detectClarificationRequest(reply)
    return withTenantContext({ orgId, userId }, async (db) => {
      const inserted = await db.insert(messages).values({ conversationId, senderId: null, content: reply, confidenceLabel }).returning()
      if (isClarification) {
        await db.update(conversations)
          .set({ clarificationRoundTrips: sql`${conversations.clarificationRoundTrips} + 1` })
          .where(eq(conversations.id, conversationId))
      }
      return inserted
    })
  } catch (err) {
    console.error("AI thread reply failed:", err)
    recordOrchestraExecution({
      orgId, userId, layerKey: "user_assistant_oa", eventType: "chat.ai_thread_reply",
      input: { conversationId }, status: "failed", durationMs: Date.now() - startedAt,
      output: { error: err instanceof Error ? err.message : String(err) },
    })
    return withTenantContext({ orgId, userId }, (db) =>
      db.insert(messages).values({
        conversationId, senderId: null,
        content: "Something went wrong generating a reply. Please try again in a moment.",
      }).returning()
    )
  }
}

// Priority 6 item 3 (VERI_CHAT_GOVERNANCE.md section 3, "VERI's Role Within
// VERI Chat -- read, summarize, recommend -- never auto-act"). The
// group-conversation counterpart to generateAiReply() above, triggered
// ONLY when detectVeriMention() fires on an explicit @veri/"ask veri" --
// never on every message the way the 1:1 AI thread's generateAiReply() is.
// Deliberately narrower than generateAiReply(): it skips the deterministic-
// route/dialogue-script/floor-tier-escalation machinery entirely (that
// machinery is designed around the 1:1 thread's own Dynamic Chain and task-
// dispatch semantics, which don't apply to "a participant asked VERI a
// question in a group chat") and reuses the SAME "user_assistant_oa"
// orchestra layer for model resolution -- see this wave's migration
// (0159_priority6_veri_chat_participant.sql) comment for why a whole new
// layer wasn't stood up for one narrow additive feature.
//
// R65 Part C Phase 4 (group-chat memory wiring): Phase 3 wired memory
// retrieval into generateAiReply() (the 1:1 AI thread) only and explicitly
// left this function untouched. This phase closes that gap by reusing the
// SAME fetchRelevantMemories()/formatMemoryBlock() pair Phase 3 already
// built -- no new retrieval logic, just a second call site. `userId` here
// is the human who @-mentioned VERI in this message, so
// fetchRelevantMemories()'s own requestingUserId scoping (see its header)
// still means this only ever surfaces THAT participant's own USER-scope
// memories, never a different group member's -- unchanged privacy posture
// from the 1:1 case, just applied to a multi-participant conversation.
async function generateVeriGroupReply(
  orgId: string, userId: string, conversationId: string, triggerMessageId: string, userMessage: string,
  conversationContext: ConversationContextRef = NO_CONVERSATION_CONTEXT
) {
  const policyDecision = enforcePolicy(
    { orgId, userId, domain: DEFAULT_DOMAIN, layerKey: "user_assistant_oa", eventType: "chat.veri_group_reply" },
    userMessage
  )
  if (!policyDecision.allowed) {
    return withTenantContext({ orgId, userId }, (db) =>
      db.insert(messages).values({ conversationId, senderId: null, content: refusalMessageFor(policyDecision) }).returning()
    )
  }

  const modelConfig = await resolveModelConfig(orgId, "user_assistant_oa")
  if (!modelConfig) {
    return withTenantContext({ orgId, userId }, (db) =>
      db.insert(messages).values({
        conversationId, senderId: null,
        content: "No AI model is configured for this organisation yet. Set one up in Settings -> AI Configuration to ask VERI here.",
      }).returning()
    )
  }

  const startedAt = Date.now()
  try {
    const locale = await getPreferredAiResponseLocale()
    const systemPromptTemplate = await resolvePromptTemplate("chat.veri_group_participant", "production", locale)
    // R63 gap-closure (2026-08-29): was buildPurposeClause(DEFAULT_DOMAIN),
    // hardcoded to "compliance" -- same fix as generateAiReply() above.
    const groupOrgDomains = await resolveOrgDomains(orgId)
    const purposeSystemPrompt = systemPromptTemplate.replace("{{PURPOSE_CLAUSE}}", buildMultiDomainPurposeClause(groupOrgDomains))
    // V2-13: same glossary + linked-entity wiring as generateAiReply() above.
    // R65 Part C Phase 4: relevant memory fetched in the same parallel batch
    // and folded into the same static-prefix systemPrompt string, exactly
    // matching generateAiReply()'s own assembly pattern (Phase 3).
    const [glossaryTerms, contextEntitySummary, relevantMemories] = await Promise.all([
      listGlossaryTerms({ orgId }).catch(() => []),
      fetchContextEntitySummary(orgId, userId, conversationContext),
      fetchRelevantMemories(orgId, userId, userMessage),
    ])
    const systemPrompt = [
      purposeSystemPrompt,
      formatGlossaryBlock(glossaryTerms),
      formatContextEntityBlock(contextEntitySummary),
      formatMemoryBlock(relevantMemories),
    ].filter(Boolean).join("\n\n")
    const history = await buildConversationHistory(orgId, userId, conversationId, triggerMessageId)
    const normalizedMessage = normalizeForLlm(userMessage)

    const { content: reply, usage } = await callLLM(
      modelConfig.provider, modelConfig.model, modelConfig.apiKey,
      systemPrompt, normalizedMessage,
      { temperature: 0.3, maxTokens: 600, history },
      modelConfig.fallback
    )

    // Same software-first gate as generateAiReply() -- see Phase 3's
    // ai-reply-gate.ts comment for the full reasoning (a raw LLM claim of
    // completed action must never reach the user unfiltered). Doubly
    // important here: VERI is one voice among several humans in this
    // conversation, so an unfiltered false-action-claim reply is more
    // likely to be mistaken for something that actually happened.
    const gateResult = passesReplyGate(reply)
    recordOrchestraExecution({
      orgId, userId, layerKey: "user_assistant_oa", eventType: "chat.veri_group_reply",
      input: { conversationId, systemPrompt: redactPii(systemPrompt), userMessage: redactPii(normalizedMessage), historyTurnCount: history.length },
      output: gateResult.passed
        ? { reply: redactPii(reply), replyLength: reply.length }
        : { reason: gateResult.reason, matchedPhrase: "matchedPhrase" in gateResult ? gateResult.matchedPhrase : undefined },
      status: gateResult.passed ? "completed" : "gated",
      durationMs: Date.now() - startedAt,
      provider: modelConfig.provider, model: modelConfig.model, usage,
    })
    if (!gateResult.passed) {
      return withTenantContext({ orgId, userId }, (db) =>
        db.insert(messages).values({
          conversationId, senderId: null,
          content: "I wasn't able to give a reliable answer to that. Please rephrase.",
        }).returning()
      )
    }
    // The system prompt asks for structured {"type":"summary",...} JSON
    // specifically on an explicit summarize request, plain text otherwise.
    // Stored verbatim either way -- structured-message.ts's
    // parseStructuredMessage() already handles both cases safely (valid
    // summary JSON renders via the structured renderer; anything else,
    // including a plain sentence or malformed JSON, returns null and falls
    // back to the exact same Markdown rendering every other message uses),
    // so there is no new failure mode from asking for JSON sometimes.
    // REVIEW-FRAMEWORK-WAVE4: this path has no pre-call escalation machinery
    // (see this function's own header comment for why), so the confidence
    // label is derived from hedging detection alone -- no pre-call signals
    // to fold in, honestly reflected as an empty signal list rather than
    // fabricated.
    const confidenceLabel = deriveConfidenceLabel(reply, [])
    const isClarification = detectClarificationRequest(reply)
    return withTenantContext({ orgId, userId }, async (db) => {
      const inserted = await db.insert(messages).values({ conversationId, senderId: null, content: reply, confidenceLabel }).returning()
      if (isClarification) {
        await db.update(conversations)
          .set({ clarificationRoundTrips: sql`${conversations.clarificationRoundTrips} + 1` })
          .where(eq(conversations.id, conversationId))
      }
      return inserted
    })
  } catch (err) {
    console.error("VERI group reply failed:", err)
    recordOrchestraExecution({
      orgId, userId, layerKey: "user_assistant_oa", eventType: "chat.veri_group_reply",
      input: { conversationId }, status: "failed", durationMs: Date.now() - startedAt,
      output: { error: err instanceof Error ? err.message : String(err) },
    })
    return withTenantContext({ orgId, userId }, (db) =>
      db.insert(messages).values({
        conversationId, senderId: null,
        content: "Something went wrong generating a reply. Please try again in a moment.",
      }).returning()
    )
  }
}

// R65 Part C Phase 4 (group-chat memory wiring -- directive §4/§13/§39):
// shared by both memory-capture call sites in sendMessage() below (the 1:1
// AI thread, and the group-chat-with-VERI path this phase adds) so the
// capture logic itself has exactly one implementation, matching this
// codebase's "reuse, don't duplicate" convention. Same non-blocking,
// best-effort posture Phase 3 established inline: detectMemorableStatement()
// decides whether to remember at all, and a capture failure (most commonly:
// no real embedding provider configured for this org) is caught and logged
// here, never surfaced to the user and never able to undo a reply that
// already succeeded.
function captureMemorableStatement(ctx: ChatContext, conversationId: string, messageId: string, content: string): void {
  const memorable = detectMemorableStatement(content)
  if (!memorable) return
  after(async () => {
    try {
      await withTenantContext({ orgId: ctx.orgId, userId: ctx.userId }, (db) =>
        createMemoryRecord(db, ctx.orgId, {
          // R68 Phase 6: the authorization identity for this write. Identity
          // only -- memory-write-authorization.ts re-derives the caller's real
          // role from compliance.users inside this same transaction. A
          // `viewer`/`client_viewer`/`external_auditor` chatting here can no
          // longer cause a memory write; the capture is already best-effort
          // (the catch below), so a refusal degrades to "nothing remembered",
          // never to a failed message send.
          actor: { orgId: ctx.orgId, userId: ctx.userId, actorUserId: ctx.userId },
          // A human's own statement in their own chat: USER-originated, not
          // AI-originated, so no model/prompt attribution is required or
          // fabricated here. detectMemorableStatement() only decides WHETHER
          // to remember; it does not author the content.
          originatorType: "USER",
          originatorId: ctx.userId,
          scopeType: "USER",
          userId: ctx.userId,
          memoryType: memorable.memoryType,
          content,
          provenanceType: "USER_CONFIRMED",
          sourceType: "message",
          sourceId: messageId,
          source: { sourceKind: "CONVERSATION", conversationId },
        })
      )
    } catch (err) {
      console.error("Memory capture failed (non-blocking):", err)
    }
  })
}

export async function sendMessage(
  ctx: ChatContext,
  conversationId: string,
  input: { content: string; isInstruction?: boolean; assigneeId?: string; dueDate?: string }
) {
  const content = input.content?.trim()
  if (!content) throw new ServiceError("content is required", 400)

  const result = await withTenantContext({ orgId: ctx.orgId, userId: ctx.userId }, async (db) => {
    await assertParticipant(db, conversationId, ctx.userId)
    const convo = await db.query.conversations.findFirst({ where: eq(conversations.id, conversationId) })
    if (!convo) throw new ServiceError("Conversation not found", 404)

    const isInstruction = Boolean(input.isInstruction) && !convo.isAiThread // can't "instruct" the AI thread
    let assigneeId: string | null = null

    if (isInstruction) {
      const otherParticipants = await db.query.conversationParticipants.findMany({
        where: and(eq(conversationParticipants.conversationId, conversationId), ne(conversationParticipants.userId, ctx.userId)),
      })
      assigneeId = input.assigneeId ?? otherParticipants[0]?.userId ?? null
      if (!assigneeId || !otherParticipants.some((p) => p.userId === assigneeId)) {
        throw new ServiceError("assigneeId must be a participant of this conversation", 400)
      }
    }

    const [message] = await db.insert(messages).values({
      conversationId, senderId: ctx.userId, content, isInstruction,
    }).returning()

    if (isInstruction && assigneeId) {
      await db.insert(instructionCommitments).values({
        orgId: ctx.orgId,
        clientId: convo.clientId,
        messageId: message.id,
        assignerId: ctx.userId,
        assigneeId,
        describedAction: content,
        dueDate: input.dueDate ? new Date(input.dueDate) : null,
      })
    }

    await db.update(conversations).set({ updatedAt: new Date() }).where(eq(conversations.id, conversationId))

    return {
      message, isAiThread: convo.isAiThread, veriParticipant: convo.veriParticipant,
      contextEntityType: convo.contextEntityType, contextEntityId: convo.contextEntityId,
    }
  })

  const response: { message: unknown; aiReply?: unknown } = {
    message: {
      id: result.message.id, senderId: result.message.senderId, content: result.message.content,
      isInstruction: result.message.isInstruction, createdAt: result.message.createdAt.toISOString(),
    },
  }

  // Priority 6 item 3: a human-authored message in a group conversation
  // VERI has been invited into, that explicitly addresses VERI, gets the
  // narrow read/summarize/recommend reply path -- generateAiReply() above
  // stays reserved for the 1:1 AI thread exactly as before (isAiThread
  // check unchanged). A guest-authored message (senderId null) can't
  // trigger this: senderId === ctx.userId is guaranteed non-null here
  // (the caller is always an authenticated participant), so there's no
  // ambiguity with the guestAccessId convention getMessages() handles.
  const conversationContext: ConversationContextRef = { contextEntityType: result.contextEntityType, contextEntityId: result.contextEntityId }

  if (!result.isAiThread && result.veriParticipant && detectVeriMention(content)) {
    const [aiMessage] = await generateVeriGroupReply(ctx.orgId, ctx.userId, conversationId, result.message.id, content, conversationContext)
    response.aiReply = { id: aiMessage.id, senderId: aiMessage.senderId, content: aiMessage.content, createdAt: aiMessage.createdAt.toISOString() }

    // R65 Part C Phase 4: capture gated on the SAME condition as retrieval
    // just above (a message that explicitly addresses VERI) -- deliberately
    // narrower than the 1:1 AI thread's "every message in the thread"
    // capture below, since an ordinary group conversation also carries
    // messages never meant for VERI at all. Gating on detectVeriMention()
    // here is this path's equivalent of "every message in the AI thread is
    // inherently addressed to VERI" (the 1:1 thread has no such distinction
    // to make, by construction).
    captureMemorableStatement(ctx, conversationId, result.message.id, content)
  }

  if (result.isAiThread) {
    const [aiMessage] = await generateAiReply(ctx.orgId, ctx.userId, conversationId, result.message.id, content, conversationContext)
    response.aiReply = { id: aiMessage.id, senderId: aiMessage.senderId, content: aiMessage.content, createdAt: aiMessage.createdAt.toISOString() }

    // R65 Part C Phase 3 (memory pipeline wiring, directive §4/§13/§39):
    // best-effort memory capture -- see captureMemorableStatement()'s own
    // header for the full reasoning (phrase heuristic, non-blocking
    // after()-slot posture, honest gap vs. the directive's full
    // canonicalization step). Phase 4 extracted this call site's original
    // inline logic into that shared helper, unchanged, so the group-chat
    // call site above could reuse it too.
    captureMemorableStatement(ctx, conversationId, result.message.id, content)

    // Inline VERI FDE evaluation (fire-and-forget, non-blocking, PASSIVE).
    // VERI FDE's own embedding-based capability check
    // (findSimilarCapabilities in fde-service.ts) already short-circuits
    // with ZERO LLM cost on a high-confidence match (>= HIGH_CONFIDENCE_
    // THRESHOLD), so running the SAME user message text through that
    // check in parallel with every AI-thread chat turn is cheap and lets
    // the product "evolve" from real user requests without the user
    // having to explicitly click away to /fde (per the Founder's own
    // framing). This runs AFTER the visible reply is already generated
    // and saved, so it never blocks or slows the chat response; every
    // error is caught internally and never surfaces to the user.
    //
    // Real bug found + fixed 2026-07-08: the first version of this call
    // omitted `{ passive: true }`, so it fell through to
    // submitFdeRequest's full LLM-evaluation-and-propose-new-agent path
    // for every message that wasn't a high-confidence match -- meaning
    // ordinary chat ("thanks", "ok") silently triggered a SECOND LLM call
    // on top of the visible reply's own, and could auto-propose garbage
    // Worker Agent proposals from casual conversation. `passive: true`
    // stops at the free embedding check; only a confident match still
    // auto-answers/auto-dispatches. The explicit /fde page ("Request a
    // capability" button) still calls submitFdeRequest WITHOUT passive,
    // so a user who deliberately asks for something gets the full
    // evaluate-and-propose pipeline exactly as before.
    after(async () => {
      try {
        const dbUser = await withTenantContext({ orgId: ctx.orgId, userId: ctx.userId }, (db) =>
          db.query.users.findFirst({ where: eq(users.id, ctx.userId) })
        )
        if (!dbUser) return
        await submitFdeRequest({ orgId: ctx.orgId, userId: ctx.userId, dbUser }, { requestText: content }, { passive: true })
      } catch (err) {
        console.error("Background FDE evaluation failed:", err)
      }
    })
  }

  return response
}

// Wave 37: regenerate the AI thread's last reply -- deletes it and re-runs
// generateAiReply() against the same trigger message. Safe to hard-delete
// (unlike human messages elsewhere in this codebase, which are never
// deleted): the AI thread never carries instructionCommitments (see the
// `!convo.isAiThread` guard above), so there is no audit/legal record tied
// to an AI-authored message's immutability.
export async function regenerateAiReply(ctx: ChatContext, conversationId: string) {
  const { triggerMessageId, triggerContent, contextEntityType, contextEntityId } = await withTenantContext({ orgId: ctx.orgId, userId: ctx.userId }, async (db) => {
    await assertParticipant(db, conversationId, ctx.userId)
    const convo = await db.query.conversations.findFirst({ where: eq(conversations.id, conversationId) })
    if (!convo?.isAiThread) throw new ServiceError("Regenerate is only available in the VERI AI thread", 400)

    const all = await db.query.messages.findMany({
      where: eq(messages.conversationId, conversationId),
      orderBy: (t, { asc }) => asc(t.createdAt),
    })
    const lastAiIndex = [...all].reverse().findIndex((m) => m.senderId === null)
    if (lastAiIndex === -1) throw new ServiceError("No AI reply to regenerate yet", 400)
    const lastAiMessage = all[all.length - 1 - lastAiIndex]
    const trigger = all.slice(0, all.length - 1 - lastAiIndex).reverse().find((m) => m.senderId !== null)
    if (!trigger) throw new ServiceError("No prior message to regenerate a reply for", 400)

    await db.delete(messages).where(eq(messages.id, lastAiMessage.id))
    return {
      triggerMessageId: trigger.id, triggerContent: trigger.content,
      contextEntityType: convo.contextEntityType, contextEntityId: convo.contextEntityId,
    }
  })

  const [aiMessage] = await generateAiReply(ctx.orgId, ctx.userId, conversationId, triggerMessageId, triggerContent, { contextEntityType, contextEntityId })
  return { id: aiMessage.id, senderId: aiMessage.senderId, content: aiMessage.content, createdAt: aiMessage.createdAt.toISOString() }
}

export async function markConversationRead(ctx: ChatContext, conversationId: string) {
  return withTenantContext({ orgId: ctx.orgId, userId: ctx.userId }, async (db) => {
    await assertParticipant(db, conversationId, ctx.userId)
    await db.update(conversationParticipants)
      .set({ lastReadAt: new Date() })
      .where(and(eq(conversationParticipants.conversationId, conversationId), eq(conversationParticipants.userId, ctx.userId)))
    return { ok: true }
  })
}

// ─── Instruction mismatches ──────────────────────────────────────────────

export async function listMyInstructionMismatches(ctx: ChatContext) {
  return withTenantContext({ orgId: ctx.orgId, userId: ctx.userId }, async (db) => {
    // RLS already restricts this to assigner-only rows; the explicit filter
    // below is defense in depth, not the sole guarantee.
    const commitmentRows = await db.query.instructionCommitments.findMany({
      where: and(eq(instructionCommitments.orgId, ctx.orgId), eq(instructionCommitments.assignerId, ctx.userId)),
    })
    const commitmentIds = commitmentRows.map((c) => c.id)
    if (commitmentIds.length === 0) return { mismatches: [] }

    const mismatchRows = await db.query.instructionMismatchDetections.findMany({
      where: inArray(instructionMismatchDetections.commitmentId, commitmentIds),
      orderBy: desc(instructionMismatchDetections.detectedAt),
    })
    const commitmentById = new Map(commitmentRows.map((c) => [c.id, c]))

    return {
      mismatches: mismatchRows.map((m) => {
        const commitment = commitmentById.get(m.commitmentId)!
        return {
          id: m.id,
          commitmentId: m.commitmentId,
          conversationMessageId: commitment.messageId,
          describedAction: commitment.describedAction,
          assigneeId: commitment.assigneeId,
          comparisonSummary: m.comparisonSummary,
          resolution: m.resolution,
          detectedAt: m.detectedAt.toISOString(),
          resolvedAt: m.resolvedAt?.toISOString() ?? null,
        }
      }),
    }
  })
}

export async function resolveInstructionMismatch(ctx: ChatContext, mismatchId: string, action: "nudge" | "confirm_fine") {
  if (action !== "nudge" && action !== "confirm_fine") throw new ServiceError("action must be 'nudge' or 'confirm_fine'", 400)

  return withTenantContext({ orgId: ctx.orgId, userId: ctx.userId }, async (db) => {
    const mismatch = await db.query.instructionMismatchDetections.findFirst({ where: eq(instructionMismatchDetections.id, mismatchId) })
    if (!mismatch) throw new ServiceError("Mismatch not found", 404)
    const commitment = await db.query.instructionCommitments.findFirst({ where: eq(instructionCommitments.id, mismatch.commitmentId) })
    if (!commitment || commitment.assignerId !== ctx.userId) throw new ServiceError("Mismatch not found", 404)

    const resolution = action === "nudge" ? "nudged" : "confirmed_fine"
    const [updated] = await db.update(instructionMismatchDetections)
      .set({ resolution, resolvedAt: new Date(), resolvedByUserId: ctx.userId })
      .where(eq(instructionMismatchDetections.id, mismatchId))
      .returning()

    // Nudging posts a system-authored message into the original thread --
    // this never touches the underlying task itself, by construction:
    // VERIDIAN never auto-corrects, it only ever surfaces a reminder.
    if (action === "nudge") {
      const originalMessage = await db.query.messages.findFirst({ where: eq(messages.id, commitment.messageId) })
      if (originalMessage) {
        const assigner = await db.query.users.findFirst({ where: eq(users.id, ctx.userId) })
        await db.insert(messages).values({
          conversationId: originalMessage.conversationId,
          senderId: null,
          content: `Reminder from ${assigner?.name ?? "the assigner"}: checking in on "${commitment.describedAction}"`,
        })
      }
    }

    // Wave 16: the Worker Agent Learning Loop's real write site (constitution
    // refinement #5/#6) -- this is the one "a human validated an AI's work
    // and it needed correcting" event already in this codebase. If the
    // mismatch is tied to a task whose plan actually dispatched a worker
    // agent, that agent's future executions should benefit from the
    // correction -- fire-and-forget, never blocks the resolve response.
    if (mismatch.relatedTaskId) {
      const stepsWithAgent = await db.query.taskExecutionPlan.findMany({
        where: eq(taskExecutionPlan.taskId, mismatch.relatedTaskId),
      })
      const agentIds = [...new Set(stepsWithAgent.map((s) => s.workerAgentId).filter((id): id is string => !!id))]
      for (const workerAgentId of agentIds) {
        await recordWorkerAgentLearning(workerAgentId, mismatch.comparisonSummary, {
          commitmentId: commitment.id, resolution: action === "nudge" ? "nudged" : "confirmed_fine",
        }).catch((err) => console.error("Failed to record worker agent learning:", err))
      }
    }

    return { id: updated.id, resolution: updated.resolution, resolvedAt: updated.resolvedAt?.toISOString() ?? null }
  })
}
