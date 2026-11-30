/**
 * Harness Cross-Domain Reasoner.
 *
 * Detectors are deterministic and run over the world model plus the source tables. Each
 * one answers a question that needs at least two domains, which is the whole point —
 * "silent in WhatsApp" is noise on its own, "silent in WhatsApp before tomorrow's meeting
 * while owing me something" is a reason to pick up the phone.
 *
 * Gemini only rewrites and ranks what the detectors already found. It is never the source
 * of a fact, and a missing key or a failed call falls back to the Hebrew templates below,
 * so the harness keeps working when the LLM is down.
 */
import { GoogleGenerativeAI, type GenerationConfig } from '@google/generative-ai'
import { and, desc, eq, gte, inArray, isNull, lte, sql } from 'drizzle-orm'
import {
  commitments,
  harnessInsights,
  meetings,
  people,
  personEmailThreads,
  projects,
  salesDocumentPayments,
  personExternalIds,
  salesDocuments,
  slackChannels,
  slackMembers,
  slackMessages,
  tasks,
  vatEntries,
  whatsappDmMessages,
  type getDb,
} from '@ak-system/database'
import { attentionReasonText, isInterrupting, loadAttention } from './relationship-attention'
import { getOwnerEmails } from '../lib/self-identity'
import { addDays, daysBetween, localDay, localDayStartIso } from '../lib/local-day'
import { getSelfPersonIds } from './self-person'
import { nodeId } from './harness-context'
import { writeHarnessStamp } from './harness-stamps'
import { getOwnerProfile } from './owner-profile'
import { listNotionWorldDisagreements, listWorldConflicts } from './world-scope'
import { BEHAVIORAL_INSIGHT_KINDS, MAX_BEHAVIORAL_DRAFTS, isBehavioralKind, runBehavioralDetectors } from './behavioral-detectors'
import { NARRATIVE_KIND, weeklyNarrativeDrafts, type NarrativeWriter } from './behavioral-narrative'
import { classifyAmbiguousReplyNeed, deterministicReplyNeed, recipientCountOf, senderEmail, type ReplyNeed } from './email-reply-need'
import {
  applyLifecycle,
  defaultMaterialKey,
  factTokens,
  insightFactsHash as lifecycleFactsHash,
  leavesOpen,
  legacyClosedAtForDrafts,
  lifecycleMigrationPending,
  loadLifecycleRows,
  markLifecycleMigrated,
  parseIdList,
  planLifecycle,
  pruneClosedMaterial,
  seedLifecycleFields,
  type KindRunStatus,
  type LifecycleDraft,
} from './harness-lifecycle'
import { DETECTOR_REVIEW_KIND, kindConfig, type InsightTier } from './harness-registry'
import {
  detectCalendarOverload,
  detectChasedOnTwoChannels,
  detectMeetingNoFollowthrough,
  detectProjectGoneQuiet,
  detectPromiseTaskStalled,
  detectQuoteGoingStale,
  detectSilentBeforeMeeting,
  detectSpendSpike,
  detectStaleCommitments,
  detectUnansweredThread,
  loadFollowthrough,
  type Followthrough,
} from './harness-detectors'
import { detectorStats, effectiveMode, isMuted, loadMuteSet, readDetectorModeOverrides, type DetectorMode } from './harness-feedback'
import { reconcileCommitmentsWithTasks } from './commitment-complete'
import { HARNESS_SOURCES, checkSources, readSourceStates, type SourceStates } from './harness-sources'
import { beginRun, finishRun, pruneRuns, type DetectorRunRecord, type DetectorStatus, type HarnessRunTrigger } from './harness-runs'

type Db = ReturnType<typeof getDb>

export type InsightSeverity = 'info' | 'attention' | 'urgent'

export interface InsightSource {
  nodeId: string
  kind: string
  label: string
}

export interface HarnessInsightDraft {
  kind: string
  title: string
  body: string
  severity: InsightSeverity
  score: number
  personId: string | null
  sources: InsightSource[]
  dedupeKey: string
  /** Days the insight stays relevant before it drops out of the list. */
  ttlDays: number
  /** Ids of every entity the card is about. Defaults to the non-person sources. */
  materialKey?: string[]
  /** Formatted tokens the text is built from. Defaults to the digit sequences in the text. */
  facts?: string[]
}

export interface ReasonResult {
  /** Raw detector output of this run, before the read-time cuts. */
  insights: HarnessInsightDraft[]
  created: number
  updated: number
  reopened: number
  retired: number
  woken: number
  model: string | null
  /** Null when another reasoner run held the lock and this one stepped aside. */
  runId: string | null
  status: 'ok' | 'partial' | 'failed' | 'skipped_locked'
  detectors: DetectorRunRecord[]
}

/** The reply gate looks at mail this old: younger is still in motion, older is history. */
const EMAIL_REPLY_MIN_DAYS = 2
const EMAIL_REPLY_MAX_DAYS = 21
/** WhatsApp and Slack DMs older than this are no longer a reply owed. */
const CHAT_REPLY_MAX_DAYS = 14
const REPLY_BACKLOG_LISTED = 5
/** How far ahead "upcoming meeting" reaches. */
const LOOKAHEAD_DAYS = 7
/** Commitments of mine with a due date inside this window, and no task, are one card. */
const DUE_WINDOW_DAYS = 7
/** Proposed commitments older than this, and not already in the due window, pile up. */
const PROPOSED_PILE_DAYS = 3
const PROPOSED_PILE_MIN = 3
/** An issued invoice with no due date is late after this many days. */
const INVOICE_OPEN_DAYS = 30
/** Past-due by this much is urgent, not just attention. */
const INVOICE_URGENT_DAYS = 14
/** WhatsApp: their last message, unanswered this long, counts toward the reply pile. */
const WA_REPLY_DAYS = 2
const REPLY_BACKLOG_MIN = 3
/** How many unlabeled threads one run may send to Gemini. The rest wait for the next run. */
const REPLY_CLASSIFY_CAP = 20
/** Bi-monthly VAT reporters file by this day of the month that opens the next period. */
export const VAT_FILING_DAY = 19
const VAT_FILING_MONTHS = new Set([1, 3, 5, 7, 9, 11])

/** Ceiling on structural cards in the list. Applied when the list is read, never when it is written. */
const MAX_INSIGHTS = 30

/** Situation cards. Attention from these kinds is push-eligible; person cards are not. */
export const SITUATION_INSIGHT_KINDS = [
  'meeting_no_followthrough',
  'calendar_overload',
  'commitment_due_no_task',
  'proposed_commitment_pile',
  'unpaid_invoice',
  'project_gone_quiet',
  'reply_backlog',
  'vat_filing_window',
] as const

const SITUATION_KIND_SET = new Set<string>(SITUATION_INSIGHT_KINDS)

function shortDate(iso: string): string {
  const [, m, d] = iso.slice(0, 10).split('-')
  return m && d ? `${Number(d)}.${Number(m)}` : iso
}

// ─── Detectors ─────────────────────────────────────────────────────────────

interface DetectorContext {
  db: Db
  today: string
  horizon: string
  now: Date
  /** Mail of the last three weeks that the gate marked needs_reply. Empty when the gate failed. */
  replyNeed: ReplyNeedGate
  /** `people` rows that are the owner. Never the subject of a person-scoped insight. */
  selfIds: Set<string>
  /** `kind|entityNodeId` pairs the owner muted. */
  mutes: Set<string>
  /** Meetings whose action items nobody picked up, and the proposed commitments that belong to them. */
  followthrough: Followthrough
  /** Which inputs of the harness are alive right now. */
  sources: SourceStates
  /** Relationship attention for every confirmed person, loaded once per run and shared. */
  attention: () => Promise<Awaited<ReturnType<typeof loadAttention>>>
  /** Conversations waiting for the owner's answer, shared by the backlog card and the two-channel card. */
  waiting: () => Promise<WaitingConversations>
  /** The owner's mode for a kind (live / shadow / off). */
  modeOf: (kind: string) => DetectorMode
}

/** What a detector may hand back beside its drafts. */
interface DetectorOutput {
  drafts: HarnessInsightDraft[]
  /** A LIMIT or a cap was hit: the drafts are true but may not be all of them. */
  truncated?: boolean
  note?: string
}

type DetectorDependency = 'replyNeed' | 'self' | 'followthrough'

interface DetectorSpec {
  name: string
  kinds: string[]
  needs?: DetectorDependency[]
  run: (ctx: DetectorContext) => Promise<HarnessInsightDraft[] | DetectorOutput>
}

interface GateThread {
  id: string
  gmailThreadId: string
  personId: string
  from: string
  accountEmail: string
  subject: string
  date: string
  messageCount: number
}

interface ReplyNeedGate {
  threads: GateThread[]
  /** Some threads are still unlabelled (classification cap, or no model key). */
  truncated: boolean
}

/** Someone who needs a 1:1 while something is still owed between you. */
async function detectCoolingWithOpenLoop(ctx: DetectorContext): Promise<HarnessInsightDraft[]> {
  const { db } = ctx
  const openCommitments = await db
    .select({ id: commitments.id, personId: commitments.personId, content: commitments.content, owner: commitments.owner })
    .from(commitments)
    .where(inArray(commitments.status, ['accepted']))
  const personIds = [...new Set(openCommitments.map((c) => c.personId).filter((id): id is string => !!id && !ctx.selfIds.has(id)))]
  if (personIds.length === 0) return []

  const peopleRows = await db
    .select({ id: people.id, name: people.name })
    .from(people)
    .where(and(inArray(people.id, personIds), eq(people.status, 'confirmed')))

  const attention = await ctx.attention()
  const out: HarnessInsightDraft[] = []
  for (const p of peopleRows) {
    const a = attention.get(p.id)
    // Only a flag sharp enough to interrupt is worth a card; milder ones live on the relationships page.
    if (!a || !isInterrupting(a)) continue
    const theirs = openCommitments.filter((c) => c.personId === p.id)
    out.push({
      kind: 'cooling_with_open_loop',
      title: `כדאי לקבוע 1:1 עם ${p.name} · יש לולאה פתוחה`,
      body: `${theirs.length} התחייבויות פתוחות · ${attentionReasonText(a).join(' · ')}`,
      severity: 'attention',
      score: Math.min(1, 0.5 + theirs.length * 0.1),
      personId: p.id,
      sources: [
        { nodeId: nodeId('person', p.id), kind: 'person', label: p.name },
        ...theirs.slice(0, 3).map((c) => ({
          nodeId: nodeId('commitment', c.id),
          kind: 'commitment',
          label: c.content.slice(0, 60),
        })),
      ],
      dedupeKey: `cooling_with_open_loop:${p.id}`,
      ttlDays: 7,
    })
  }
  return out
}

function inDueWindow(due: string | null, today: string): boolean {
  if (!due) return false
  const day = due.slice(0, 10)
  return day >= addDays(today, -DUE_WINDOW_DAYS) && day <= addDays(today, DUE_WINDOW_DAYS)
}

function closedVatPeriod(today: string): { year: number; period: number; day: number } | null {
  const [year, month, day] = today.split('-').map(Number)
  if (!year || !month || !day) return null
  if (!VAT_FILING_MONTHS.has(month) || day > VAT_FILING_DAY) return null
  const current = Math.ceil(month / 2)
  if (current === 1) return { year: year - 1, period: 6, day }
  return { year, period: current - 1, day }
}

/** Promises I made that have a date and were never turned into a task. */
async function detectCommitmentDueNoTask(ctx: DetectorContext): Promise<HarnessInsightDraft[]> {
  const { db, today } = ctx
  const rows = await db
    .select({ id: commitments.id, content: commitments.content, dueInferred: commitments.dueInferred })
    .from(commitments)
    .where(and(
      eq(commitments.owner, 'me'),
      isNull(commitments.taskId),
      inArray(commitments.status, ['proposed', 'accepted']),
    ))
  const due = rows.filter((r) => inDueWindow(r.dueInferred, today))
  if (due.length === 0) return []
  const overdue = due.some((r) => (r.dueInferred ?? '').slice(0, 10) < today)
  return [{
    kind: 'commitment_due_no_task',
    title: overdue ? `${due.length} התחייבויות שלך באיחור בלי משימה` : `${due.length} התחייבויות שלך מגיעות למועד בלי משימה`,
    body: due.slice(0, 3).map((r) => r.content.slice(0, 60)).join(' · '),
    severity: overdue ? 'urgent' : 'attention',
    score: overdue ? 0.8 : 0.6,
    personId: null,
    sources: due.slice(0, 3).map((r) => ({ nodeId: nodeId('commitment', r.id), kind: 'commitment', label: r.content.slice(0, 40) })),
    materialKey: due.map((r) => nodeId('commitment', r.id)),
    dedupeKey: 'commitment_due_no_task',
    ttlDays: 7,
  }]
}

/** A pile of proposed commitments nobody accepted or dismissed. */
async function detectProposedPile(ctx: DetectorContext): Promise<HarnessInsightDraft[]> {
  const { db, today } = ctx
  const cutoff = localDayStartIso(addDays(today, -PROPOSED_PILE_DAYS + 1))
  const rows = await db
    .select({
      id: commitments.id,
      content: commitments.content,
      owner: commitments.owner,
      dueInferred: commitments.dueInferred,
      taskId: commitments.taskId,
    })
    .from(commitments)
    .where(and(eq(commitments.status, 'proposed'), lte(commitments.createdAt, cutoff)))
  const pile = rows
    .filter((r) => !(r.owner === 'me' && r.taskId == null && inDueWindow(r.dueInferred, today)))
    // Already on the "meeting with no follow-through" card: one waiting item, one card.
    .filter((r) => !ctx.followthrough.commitmentIds.has(r.id))
  if (pile.length < PROPOSED_PILE_MIN) return []
  return [{
    kind: 'proposed_commitment_pile',
    title: `${pile.length} התחייבויות מחכות להחלטה`,
    body: pile.slice(0, 3).map((r) => r.content.slice(0, 60)).join(' · '),
    severity: 'attention',
    score: Math.min(1, 0.4 + pile.length * 0.05),
    personId: null,
    sources: pile.slice(0, 3).map((r) => ({ nodeId: nodeId('commitment', r.id), kind: 'commitment', label: r.content.slice(0, 40) })),
    materialKey: pile.map((r) => nodeId('commitment', r.id)),
    dedupeKey: 'proposed_commitment_pile',
    ttlDays: 7,
  }]
}

function formatMoney(amount: number, currency: string): string {
  const rounded = Math.round(amount).toLocaleString('he-IL')
  return currency === 'ILS' ? `${rounded} ₪` : `${rounded} ${currency}`
}

/**
 * Tax invoices still waiting for payment.
 *
 * The owner's rule: an invoice is paid when a receipt was issued for it. So only `tax_invoice`
 * documents count (never a quote, a proforma or a combined invoice-receipt), and what closes
 * one is the payments on issued receipts that point at it. A payment recorded on the invoice
 * itself, with no receipt, leaves it open and the card says the receipt is missing.
 */
async function detectUnpaidInvoice(ctx: DetectorContext): Promise<HarnessInsightDraft[]> {
  const { db, today } = ctx
  const invoices = await db
    .select({
      id: salesDocuments.id,
      clientName: salesDocuments.clientName,
      total: salesDocuments.total,
      currency: salesDocuments.currency,
      dueDate: salesDocuments.dueDate,
      issueDate: salesDocuments.issueDate,
    })
    .from(salesDocuments)
    .where(and(
      eq(salesDocuments.docType, 'tax_invoice'),
      eq(salesDocuments.status, 'issued'),
      isNull(salesDocuments.creditedByDocumentId),
    ))
    .orderBy(salesDocuments.issueDate)
  if (invoices.length === 0) return []

  const invoiceIds = invoices.map((d) => d.id)
  const receipts = await db
    .select({ id: salesDocuments.id, invoiceId: salesDocuments.relatedDocumentId, total: salesDocuments.total })
    .from(salesDocuments)
    .where(and(
      eq(salesDocuments.docType, 'receipt'),
      eq(salesDocuments.status, 'issued'),
      inArray(salesDocuments.relatedDocumentId, invoiceIds),
    ))
  const paymentRows = await db
    .select({ documentId: salesDocumentPayments.documentId, amount: salesDocumentPayments.amount })
    .from(salesDocumentPayments)
    .where(inArray(salesDocumentPayments.documentId, [...invoiceIds, ...receipts.map((r) => r.id)]))
  const paidOn = new Map<string, number>()
  for (const payment of paymentRows) {
    paidOn.set(payment.documentId, (paidOn.get(payment.documentId) ?? 0) + (Number(payment.amount) || 0))
  }
  const receipted = new Map<string, number>()
  for (const receipt of receipts) {
    if (!receipt.invoiceId) continue
    // A receipt with no payment rows still acknowledges its own total.
    const amount = paidOn.get(receipt.id) ?? (Number(receipt.total) || 0)
    receipted.set(receipt.invoiceId, (receipted.get(receipt.invoiceId) ?? 0) + amount)
  }

  const staleBefore = addDays(today, -INVOICE_OPEN_DAYS)
  const urgentBefore = addDays(today, -INVOICE_URGENT_DAYS)
  const waiting = invoices.flatMap((d) => {
    const openAmount = (Number(d.total) || 0) - (receipted.get(d.id) ?? 0)
    if (openAmount < 0.005) return []
    const lateFrom = d.dueDate ? d.dueDate.slice(0, 10) : addDays(d.issueDate.slice(0, 10), INVOICE_OPEN_DAYS)
    return [{
      ...d,
      openAmount,
      missingReceipt: (paidOn.get(d.id) ?? 0) > 0,
      late: d.dueDate ? d.dueDate.slice(0, 10) < today : d.issueDate.slice(0, 10) <= staleBefore,
      urgent: lateFrom <= urgentBefore,
    }]
  })
  if (waiting.length === 0) return []

  const urgent = waiting.some((d) => d.urgent)
  const late = waiting.some((d) => d.late)
  const line = (d: (typeof waiting)[number]) =>
    `${d.clientName || d.id}: ${formatMoney(d.openAmount, d.currency)}${d.missingReceipt ? ' (נרשם תשלום — חסרה קבלה)' : ''}`
  return [{
    kind: 'unpaid_invoice',
    title: waiting.length === 1 ? 'ממתין לתשלום: חשבונית מס אחת' : `ממתין לתשלום: ${waiting.length} חשבוניות מס`,
    body: waiting.slice(0, 5).map(line).join(' · '),
    // Waiting inside the payment terms is a state, not a problem.
    severity: urgent ? 'urgent' : late ? 'attention' : 'info',
    score: urgent ? 0.9 : late ? 0.65 : 0.35,
    personId: null,
    sources: waiting.slice(0, 5).map((d) => ({ nodeId: `invoice:${d.id}`, kind: 'invoice', label: d.clientName || d.id })),
    materialKey: waiting.map((d) => `invoice:${d.id}`),
    dedupeKey: 'unpaid_invoice',
    ttlDays: 14,
  }]
}

export interface WaitingConversation {
  id: string
  label: string
  /** Epoch ms of their last message. */
  at: number
  channel: 'email' | 'whatsapp' | 'slack'
  /** Null for a Slack DM with someone who is not linked to a contact. */
  personId: string | null
  /** Mail subject; empty for chats, whose text never leaves its table. */
  subject: string
}

export interface WaitingConversations {
  waiting: WaitingConversation[]
  notes: string[]
}

/**
 * One card for conversations where the other side spoke last and is still waiting.
 *
 * Counted per conversation, never per stored row: an email thread is one item however many
 * people are on it, and a Slack channel with traffic is not a question addressed to the owner.
 */
/** Every conversation where the other side spoke last and is still waiting. Loaded once per run. */
async function loadWaitingConversations(ctx: Omit<DetectorContext, 'waiting'>): Promise<WaitingConversations> {
  const { db, now } = ctx
  const nowMs = now.getTime()
  const waiting: WaitingConversation[] = []
  const notes: string[] = []
  const nameOf = async (ids: string[]) =>
    new Map(
      ids.length > 0
        ? (await db.select({ id: people.id, name: people.name }).from(people).where(inArray(people.id, ids))).map((p) => [p.id, p.name] as const)
        : [],
    )

  // Email: the gate holds needs_reply mail 2–21 days old. Keep threads whose last message is not the owner's.
  const ownerEmails = getOwnerEmails()
  const emailThreads = new Map<string, GateThread>()
  for (const thread of ctx.replyNeed.threads) {
    const sender = senderEmail(thread.from)
    if (sender && (ownerEmails.has(sender) || sender === thread.accountEmail.toLowerCase())) continue
    if (ctx.selfIds.has(thread.personId)) continue
    if (!emailThreads.has(thread.gmailThreadId)) emailThreads.set(thread.gmailThreadId, thread)
  }
  const emailNames = await nameOf([...new Set([...emailThreads.values()].map((t) => t.personId))])
  for (const thread of emailThreads.values()) {
    waiting.push({
      id: `email:${thread.gmailThreadId}`,
      label: `${emailNames.get(thread.personId) ?? senderEmail(thread.from) ?? 'מייל'} · ${thread.subject.slice(0, 40)}`,
      at: new Date(thread.date).getTime(),
      channel: 'email',
      personId: thread.personId,
      subject: thread.subject,
    })
  }

  // WhatsApp DMs: their last message, between two and fourteen days old.
  const chatFrom = nowMs - CHAT_REPLY_MAX_DAYS * 86400000
  const chatUntil = nowMs - WA_REPLY_DAYS * 86400000
  const dmRows = await db
    .select({ personId: whatsappDmMessages.personId, fromMe: whatsappDmMessages.fromMe, ts: whatsappDmMessages.ts })
    .from(whatsappDmMessages)
    .where(gte(whatsappDmMessages.ts, chatFrom))
    .orderBy(desc(whatsappDmMessages.ts))
  const latestDm = new Map<string, { fromMe: boolean; ts: number }>()
  for (const message of dmRows) {
    if (ctx.selfIds.has(message.personId)) continue
    if (!latestDm.has(message.personId)) latestDm.set(message.personId, { fromMe: !!message.fromMe, ts: message.ts })
  }
  const waitingDm = [...latestDm.entries()].filter(([, m]) => !m.fromMe && m.ts <= chatUntil)
  const dmNames = await nameOf(waitingDm.map(([id]) => id))
  for (const [personId, message] of waitingDm) {
    const name = dmNames.get(personId)
    if (!name) continue
    waiting.push({ id: `whatsapp:${personId}`, label: `${name} · וואטסאפ`, at: message.ts, channel: 'whatsapp', personId, subject: '' })
  }

  // Slack: direct messages only, and only when the bridge knows which member is the owner.
  const selfMembers = new Set(
    (await db.select({ userId: slackMembers.userId }).from(slackMembers).where(eq(slackMembers.isSelf, true))).map((m) => m.userId),
  )
  const dmChannels = await db
    .select({ channelId: slackChannels.channelId, name: slackChannels.name, memberNames: slackChannels.memberNames, memberIds: slackChannels.memberIds })
    .from(slackChannels)
    .where(eq(slackChannels.kind, 'dm'))
  const personBySlackUser = new Map(
    (await db.select({ personId: personExternalIds.personId, externalId: personExternalIds.externalId }).from(personExternalIds).where(eq(personExternalIds.provider, 'slack'))).map(
      (r) => [r.externalId, r.personId] as const,
    ),
  )
  if (dmChannels.length > 0 && selfMembers.size === 0) {
    notes.push('slack: not_configured (no member is marked as the owner)')
  } else if (dmChannels.length > 0) {
    const slackRows = await db
      .select({ channelId: slackMessages.channelId, userId: slackMessages.userId, ts: slackMessages.ts })
      .from(slackMessages)
      .where(and(
        inArray(slackMessages.channelId, dmChannels.map((c) => c.channelId)),
        gte(slackMessages.ts, chatFrom),
        sql`${slackMessages.deleted} = 0`,
      ))
      .orderBy(desc(slackMessages.ts))
    const latestSlack = new Map<string, { userId: string; ts: number }>()
    for (const message of slackRows) {
      if (!latestSlack.has(message.channelId)) latestSlack.set(message.channelId, { userId: message.userId, ts: message.ts })
    }
    for (const channel of dmChannels) {
      const last = latestSlack.get(channel.channelId)
      if (!last || selfMembers.has(last.userId) || last.ts > chatUntil) continue
      const members = parseIdList(channel.memberNames) ?? []
      const personId = (parseIdList(channel.memberIds) ?? []).map((id) => personBySlackUser.get(id)).find((id): id is string => !!id) ?? null
      waiting.push({ id: `slack:${channel.channelId}`, label: `${members[0] ?? channel.name} · Slack`, at: last.ts, channel: 'slack', personId, subject: '' })
    }
  }

  return { waiting: waiting.sort((a, b) => a.at - b.at), notes }
}

async function detectReplyBacklog(ctx: DetectorContext): Promise<DetectorOutput> {
  const { today } = ctx
  const loaded = await ctx.waiting()
  const waiting = loaded.waiting
  const notes = [...loaded.notes]
  // What is counted is true whatever the freshness. But a stale channel may be hiding more, so the
  // count is a lower bound and a shorter list must not read as the backlog shrinking.
  const unchecked = [
    ...(ctx.sources.gmail === 'stale' && ctx.sources.outlook_mail !== 'ok' ? ['מייל'] : []),
    ...(ctx.sources.whatsapp === 'stale' ? ['וואטסאפ'] : []),
    ...(ctx.sources.slack === 'stale' ? ['Slack'] : []),
  ]
  if (unchecked.length > 0) notes.push(`stale: ${unchecked.join(', ')}`)
  const truncated = ctx.replyNeed.truncated || unchecked.length > 0
  const note = notes.length > 0 ? notes.join('; ') : undefined
  if (waiting.length < REPLY_BACKLOG_MIN) return { drafts: [], truncated, note }
  const total = waiting.length
  const oldestDays = daysBetween(localDay(waiting[0].at), today)
  return {
    truncated,
    note,
    drafts: [{
      kind: 'reply_backlog',
      title: `${truncated ? 'לפחות ' : ''}${total} שיחות מחכות לתשובה`,
      body: `${waiting.slice(0, REPLY_BACKLOG_LISTED).map((w) => w.label).join(' · ')}${unchecked.length > 0 ? ` · לא נבדק: ${unchecked.join(', ')}` : ''}`,
      severity: 'attention',
      score: Math.min(1, 0.4 + total * 0.05 + (oldestDays > 7 ? 0.1 : 0)),
      personId: null,
      sources: waiting.slice(0, REPLY_BACKLOG_LISTED).map((w) => ({ nodeId: w.id, kind: 'conversation', label: w.label })),
      materialKey: waiting.map((w) => w.id),
      dedupeKey: 'reply_backlog',
      ttlDays: 3,
    }],
  }
}

/** Reminder while the previous bimonthly VAT period is still inside the filing window. */
async function detectVatFilingWindow(ctx: DetectorContext): Promise<HarnessInsightDraft[]> {
  const { db, today } = ctx
  const closed = closedVatPeriod(today)
  if (!closed) return []
  const rows = await db
    .select({ id: vatEntries.id })
    .from(vatEntries)
    .where(and(eq(vatEntries.year, closed.year), eq(vatEntries.period, closed.period)))
  const left = VAT_FILING_DAY - closed.day
  const urgent = closed.day >= VAT_FILING_DAY - 2
  return [{
    kind: 'vat_filing_window',
    title: !urgent
      ? `חלון דיווח מע״מ פתוח עד ה-${VAT_FILING_DAY}`
      : left <= 0
        ? 'חלון המע״מ נסגר היום'
        : `חלון המע״מ נסגר בעוד ${left} ימים`,
    body: `${rows.length} רשומות לתקופה ${closed.period}/${closed.year}. תזכורת לבדוק את התקופה, לא ייעוץ מס.`,
    severity: urgent ? 'urgent' : 'attention',
    score: urgent ? 0.9 : 0.55,
    personId: null,
    sources: [{ nodeId: `vat:${closed.year}:${closed.period}`, kind: 'vat_period', label: `${closed.period}/${closed.year}` }],
    dedupeKey: `vat_filing_window:${closed.year}:${closed.period}`,
    ttlDays: Math.max(1, VAT_FILING_DAY - closed.day + 1),
  }]
}

export const PRIORITY_QUIET_DAYS = 7

function isoWeek(date: string): string {
  const d = new Date(`${date}T00:00:00Z`)
  const dayNum = (d.getUTCDay() + 6) % 7
  d.setUTCDate(d.getUTCDate() - dayNum + 3)
  const firstThursday = new Date(Date.UTC(d.getUTCFullYear(), 0, 4))
  const week = 1 + Math.round(((d.getTime() - firstThursday.getTime()) / 86400000 - 3 + ((firstThursday.getUTCDay() + 6) % 7)) / 7)
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, '0')}`
}

/** A stated priority whose project had no meeting or task change for a week (spec: owner-priorities-profile). */
async function detectPriorityNeglected(ctx: DetectorContext): Promise<HarnessInsightDraft[]> {
  const { db, today } = ctx
  const profile = await getOwnerProfile(db)
  const linked = profile.priorities.filter((p) => p.projectId && (!p.until || p.until >= today))
  if (linked.length === 0) return []
  const cut = addDays(today, -PRIORITY_QUIET_DAYS)
  const ids = linked.map((p) => p.projectId as string)
  const [meetingRows, taskRows, projectRows] = await Promise.all([
    db.select({ projectId: meetings.projectId }).from(meetings).where(and(inArray(meetings.projectId, ids), gte(meetings.date, cut), lte(meetings.date, today))),
    db.select({ projectId: tasks.projectId }).from(tasks).where(and(inArray(tasks.projectId, ids), gte(tasks.updatedAt, localDayStartIso(cut)))),
    db.select({ id: projects.id, name: projects.name }).from(projects).where(inArray(projects.id, ids)),
  ])
  const active = new Set([...meetingRows, ...taskRows].map((r) => r.projectId))
  const names = new Map(projectRows.map((p) => [p.id, p.name]))
  return linked
    .filter((p) => names.has(p.projectId as string) && !active.has(p.projectId as string))
    .map((p) => {
      const rank = profile.priorities.findIndex((x) => x.id === p.id) + 1
      const name = names.get(p.projectId as string) as string
      return {
        kind: 'priority_neglected',
        title: `עדיפות ${rank} בלי תנועה: ${p.title}`,
        body: `${name} — אין פגישה או שינוי במשימות ${PRIORITY_QUIET_DAYS} ימים.`,
        severity: 'attention' as const,
        score: Math.max(0.4, 0.8 - rank * 0.05),
        personId: null,
        sources: [{ nodeId: nodeId('project', p.projectId as string), kind: 'project', label: name }],
        // The week is what the card is about, not part of its identity: a dismissal holds across weeks.
        materialKey: [isoWeek(today)],
        dedupeKey: `priority_neglected:${p.id}`,
        ttlDays: 7,
      }
    })
}

/** Meetings/tasks linked to a project of another world (spec: project-world-scoping). One per world pair. */
async function detectProjectWorldConflict(ctx: DetectorContext): Promise<HarnessInsightDraft[]> {
  const conflicts = await listWorldConflicts(ctx.db)
  const byPair = new Map<string, typeof conflicts>()
  for (const c of conflicts) {
    const key = [c.itemWorld, c.projectWorld].sort().join(':')
    byPair.set(key, [...(byPair.get(key) ?? []), c])
  }
  return [...byPair.entries()].map(([pair, list]) => {
    const first = list[0]
    return {
      kind: 'project_world_conflict',
      title: `${list.length} קישורים בין ${first.itemWorldName} ל-${first.projectWorldName}`,
      body: list.slice(0, 5).map((c) => `${c.title} ← ${c.projectName}`).join(' · '),
      severity: 'attention' as const,
      score: 0.45,
      personId: null,
      sources: list.slice(0, 5).flatMap((c) => [
        { nodeId: nodeId('project', c.projectId), kind: 'project', label: c.projectName },
        ...(c.kind === 'meeting' ? [{ nodeId: nodeId('meeting', c.id), kind: 'meeting', label: c.title }] : []),
      ]),
      materialKey: list.map((c) => `${c.kind}:${c.id}`),
      dedupeKey: `project_world_conflict:${pair}`,
      ttlDays: 7,
    }
  })
}

/** Notion files a meeting under a different world than ARO does. ARO's stays; the owner decides. */
async function detectNotionWorldDisagreement(ctx: DetectorContext): Promise<HarnessInsightDraft[]> {
  const list = await listNotionWorldDisagreements(ctx.db)
  if (list.length === 0) return []
  return [{
    kind: 'notion_world_disagreement',
    title: `${list.length} פגישות ש-Notion משייך לעולם אחר`,
    body: list.slice(0, 5).map((d) => `${d.title}: ARO ${d.aroWorldName} · Notion ${d.notionWorldName}`).join(' · '),
    severity: 'info' as const,
    score: 0.3,
    personId: null,
    sources: list.slice(0, 5).map((d) => ({ nodeId: nodeId('meeting', d.meetingId), kind: 'meeting', label: d.title })),
    materialKey: list.map((d) => nodeId('meeting', d.meetingId)),
    dedupeKey: 'notion_world_disagreement',
    ttlDays: 7,
  }]
}

const HEBREW_KIND_HINT = 'ראה הגדרות ← אבחון התובנות'

/**
 * A detector that keeps producing cards the owner never acts on. Nothing is demoted
 * automatically: this card says so, and the owner decides in diagnostics.
 */
async function detectDetectorReview(ctx: DetectorContext): Promise<HarnessInsightDraft[]> {
  const flagged = (await detectorStats(ctx.db, ctx.now)).filter((s) => s.suggestShadow)
  if (flagged.length === 0) return []
  return [{
    kind: DETECTOR_REVIEW_KIND,
    title: flagged.length === 1 ? 'סוג תובנה אחד כמעט לא מועיל לך' : `${flagged.length} סוגי תובנות כמעט לא מועילים לך`,
    body: `${flagged.map((s) => `${s.kind}: ${s.acted} מתוך ${s.acted + s.dismissed + s.ignored}`).join(' · ')} · מומלץ להעביר למצב שקט. ${HEBREW_KIND_HINT}`,
    severity: 'info',
    score: 0.3,
    personId: null,
    sources: flagged.map((s) => ({ nodeId: `detector:${s.kind}`, kind: 'detector', label: s.kind })),
    materialKey: flagged.map((s) => `detector:${s.kind}`),
    dedupeKey: DETECTOR_REVIEW_KIND,
    ttlDays: 7,
  }]
}

const STRUCTURAL_DETECTORS: DetectorSpec[] = [
  { name: 'silent_before_meeting', kinds: ['silent_before_meeting'], needs: ['self'], run: detectSilentBeforeMeeting },
  { name: 'cooling_with_open_loop', kinds: ['cooling_with_open_loop'], needs: ['self'], run: detectCoolingWithOpenLoop },
  { name: 'stale_commitment', kinds: ['stale_commitment'], needs: ['self'], run: detectStaleCommitments },
  { name: 'spend_spike_vs_meetings', kinds: ['spend_spike_vs_meetings'], run: detectSpendSpike },
  { name: 'unanswered_thread', kinds: ['unanswered_thread'], needs: ['self'], run: detectUnansweredThread },
  { name: 'meeting_no_followthrough', kinds: ['meeting_no_followthrough'], needs: ['followthrough'], run: async (ctx) => detectMeetingNoFollowthrough(ctx.followthrough) },
  { name: 'calendar_overload', kinds: ['calendar_overload'], run: detectCalendarOverload },
  { name: 'commitment_due_no_task', kinds: ['commitment_due_no_task'], run: detectCommitmentDueNoTask },
  { name: 'proposed_commitment_pile', kinds: ['proposed_commitment_pile'], needs: ['followthrough'], run: detectProposedPile },
  { name: 'unpaid_invoice', kinds: ['unpaid_invoice'], run: detectUnpaidInvoice },
  { name: 'project_gone_quiet', kinds: ['project_gone_quiet'], run: detectProjectGoneQuiet },
  { name: 'reply_backlog', kinds: ['reply_backlog'], needs: ['self', 'replyNeed'], run: detectReplyBacklog },
  { name: 'vat_filing_window', kinds: ['vat_filing_window'], run: detectVatFilingWindow },
  { name: 'priority_neglected', kinds: ['priority_neglected'], run: detectPriorityNeglected },
  { name: 'project_world_conflict', kinds: ['project_world_conflict'], run: detectProjectWorldConflict },
  { name: 'notion_world_disagreement', kinds: ['notion_world_disagreement'], run: detectNotionWorldDisagreement },
  { name: 'detector_review', kinds: [DETECTOR_REVIEW_KIND], run: detectDetectorReview },
  { name: 'promise_task_stalled', kinds: ['promise_task_stalled'], needs: ['self'], run: detectPromiseTaskStalled },
  { name: 'quote_going_stale', kinds: ['quote_going_stale'], run: detectQuoteGoingStale },
  { name: 'chased_on_two_channels', kinds: ['chased_on_two_channels'], needs: ['self', 'replyNeed'], run: async (ctx) => detectChasedOnTwoChannels(ctx, await ctx.waiting()) },
]

const BEHAVIORAL_DETECTOR_KINDS = BEHAVIORAL_INSIGHT_KINDS.filter((k) => k !== NARRATIVE_KIND)

/**
 * Which recent mail is waiting for an answer.
 *
 * Deterministic rules decide most threads; the rest go to the model, a capped number per run.
 * A failed model call throws: the caller must report "unknown", not "nothing to answer".
 */
async function loadReplyNeed(db: Db, today: string, now: Date): Promise<ReplyNeedGate> {
  const oldest = addDays(today, -EMAIL_REPLY_MAX_DAYS)
  const newest = addDays(today, -EMAIL_REPLY_MIN_DAYS)
  const rows = (
    await db
      .select({
        id: personEmailThreads.id,
        gmailThreadId: personEmailThreads.gmailThreadId,
        personId: personEmailThreads.personId,
        accountEmail: personEmailThreads.accountEmail,
        from: personEmailThreads.from,
        to: personEmailThreads.to,
        subject: personEmailThreads.subject,
        snippet: personEmailThreads.snippet,
        messageCount: personEmailThreads.messageCount,
        recipientCount: personEmailThreads.recipientCount,
        date: personEmailThreads.date,
        replyNeed: personEmailThreads.replyNeed,
      })
      .from(personEmailThreads)
      // Coarse cut in SQL (the column is an ISO timestamp); the exact local-day window is applied below.
      .where(gte(personEmailThreads.date, addDays(oldest, -1)))
      .orderBy(desc(personEmailThreads.date))
  ).filter((t) => {
    const day = localDay(t.date)
    return day >= oldest && day <= newest
  })
  if (rows.length === 0) return { threads: [], truncated: false }

  const keys = [...new Set(rows.map((t) => t.gmailThreadId))]
  const linked = new Set<string>()
  for (let i = 0; i < keys.length; i += 200) {
    const chunk = await db
      .select({ sourceId: commitments.sourceId })
      .from(commitments)
      .where(and(
        eq(commitments.source, 'email'),
        inArray(commitments.status, ['proposed', 'accepted']),
        inArray(commitments.sourceId, keys.slice(i, i + 200)),
      ))
    for (const row of chunk) if (row.sourceId) linked.add(row.sourceId)
  }

  const ownerEmails = getOwnerEmails()
  const nowIso = now.toISOString()
  const decidedByThread = new Map<string, ReplyNeed | null>()
  const threads: GateThread[] = []
  let classified = 0
  let truncated = false

  for (const thread of rows) {
    let label: ReplyNeed | null
    if (decidedByThread.has(thread.gmailThreadId)) {
      label = decidedByThread.get(thread.gmailThreadId) ?? null
    } else {
      const decided = deterministicReplyNeed({
        from: thread.from,
        to: thread.to,
        subject: thread.subject,
        snippet: thread.snippet,
        commitmentLinked: linked.has(thread.gmailThreadId),
        recipientCount: recipientCountOf(thread.to, thread.recipientCount),
        ownerEmails,
      })
      const stored = thread.replyNeed as ReplyNeed | null
      if (decided === 'fyi') label = 'fyi' // the hard rules also correct labels stored before they existed
      else if (stored === 'needs_reply' || stored === 'fyi' || stored === 'chatter') label = stored
      else if (decided) label = decided
      else if (classified >= REPLY_CLASSIFY_CAP) {
        truncated = true
        label = null
      } else {
        classified++
        label = await classifyAmbiguousReplyNeed(thread.subject, thread.snippet)
      }
      decidedByThread.set(thread.gmailThreadId, label)
    }
    if (label && label !== thread.replyNeed) {
      await db.update(personEmailThreads).set({ replyNeed: label, replyNeedAt: nowIso }).where(eq(personEmailThreads.id, thread.id))
    }
    if (label === 'needs_reply') {
      threads.push({
        id: thread.id,
        gmailThreadId: thread.gmailThreadId,
        personId: thread.personId,
        from: thread.from,
        accountEmail: thread.accountEmail,
        subject: thread.subject,
        date: thread.date,
        messageCount: thread.messageCount ?? 1,
      })
    }
  }
  return { threads, truncated }
}

export interface DetectorsRun {
  /** Everything the detectors found, with no ranking and no cap. */
  drafts: HarnessInsightDraft[]
  records: DetectorRunRecord[]
  /** Per insight kind: did its detector run cleanly and completely? */
  kindStatus: Map<string, KindRunStatus>
}

function errorText(err: unknown): string {
  return (err instanceof Error ? err.message : String(err)).slice(0, 300)
}

/**
 * Runs every detector and reports, for each, whether it fired, was clear, or could not tell.
 * One failing detector does not take the run down, and it does not look like a clear one either.
 */
export async function runDetectorsDetailed(
  db: Db,
  now = new Date(),
  narrativeWriter?: NarrativeWriter,
): Promise<DetectorsRun> {
  const today = localDay(now)
  const failedDependencies = new Map<DetectorDependency, string>()

  let replyNeed: ReplyNeedGate = { threads: [], truncated: false }
  try {
    replyNeed = await loadReplyNeed(db, today, now)
  } catch (err) {
    console.warn('[harness-reasoner] reply-need gate failed:', err)
    failedDependencies.set('replyNeed', errorText(err))
  }
  let selfIds = new Set<string>()
  try {
    selfIds = await getSelfPersonIds(db)
  } catch (err) {
    console.warn('[harness-reasoner] owner lookup failed:', err)
    failedDependencies.set('self', errorText(err))
  }
  let followthrough: Followthrough = { meetings: [], commitmentIds: new Set() }
  try {
    followthrough = await loadFollowthrough(db, today)
  } catch (err) {
    console.warn('[harness-reasoner] follow-through load failed:', err)
    failedDependencies.set('followthrough', errorText(err))
  }
  // A failed mute lookup must not un-mute anything: without it the person detectors do not run.
  let mutes = new Set<string>()
  try {
    mutes = await loadMuteSet(db)
  } catch (err) {
    console.warn('[harness-reasoner] mute lookup failed:', err)
    failedDependencies.set('self', errorText(err))
  }
  // If the stamps themselves cannot be read, the detectors run as before: an unreadable ledger of
  // sources must not blind the whole harness. Nothing is then claimed about freshness.
  let sources: SourceStates
  try {
    sources = await readSourceStates(db, now)
  } catch (err) {
    console.warn('[harness-reasoner] source stamps unreadable:', err)
    sources = Object.fromEntries(HARNESS_SOURCES.map((s) => [s, 'ok'])) as SourceStates
  }
  const overrides = await readDetectorModeOverrides(db).catch(() => ({}))
  let attentionOnce: ReturnType<DetectorContext['attention']> | null = null
  let waitingOnce: Promise<WaitingConversations> | null = null
  const base = { db, today, horizon: addDays(today, LOOKAHEAD_DAYS), now, replyNeed, selfIds, mutes, followthrough, sources }
  const ctx: DetectorContext = {
    ...base,
    attention: () => (attentionOnce ??= loadAttention(db, { now, sourceStates: sources })),
    waiting: () => (waitingOnce ??= loadWaitingConversations({ ...base, attention: ctx.attention, modeOf: ctx.modeOf })),
    modeOf: (kind) => effectiveMode(overrides, kind),
  }

  const specs: DetectorSpec[] = [
    ...STRUCTURAL_DETECTORS,
    { name: 'behavioral', kinds: [...BEHAVIORAL_DETECTOR_KINDS], needs: ['self'], run: (c) => runBehavioralDetectors(c.db, c.now) },
    { name: 'weekly_narrative', kinds: [NARRATIVE_KIND], run: (c) => weeklyNarrativeDrafts(c.db, c.now, narrativeWriter) },
  ]

  const results = await Promise.all(
    specs.map(async (spec): Promise<{ record: DetectorRunRecord; drafts: HarnessInsightDraft[] }> => {
      const started = Date.now()
      // A detector is as fresh as its stalest required source.
      const needs = kindConfig(spec.kinds[0])
      const verdict = checkSources(needs, sources)
      if (!verdict.run) {
        return { record: { name: spec.name, status: verdict.status, ms: 0, raw: 0, error: verdict.reason }, drafts: [] }
      }
      const missing = (spec.needs ?? []).find((need) => failedDependencies.has(need))
      if (missing) {
        return {
          record: { name: spec.name, status: 'skipped_dependency', ms: 0, raw: 0, error: `${missing}: ${failedDependencies.get(missing)}` },
          drafts: [],
        }
      }
      try {
        const output = await spec.run(ctx)
        const { drafts, truncated, note } = Array.isArray(output) ? { drafts: output, truncated: false, note: undefined } : output
        return {
          record: { name: spec.name, status: 'ok', ms: Date.now() - started, raw: drafts.length, ...(truncated ? { truncated: true } : {}), ...(note ? { note } : {}) },
          drafts,
        }
      } catch (err) {
        console.warn(`[harness-reasoner] detector ${spec.name} failed:`, err)
        return { record: { name: spec.name, status: 'error', ms: Date.now() - started, raw: 0, error: errorText(err) }, drafts: [] }
      }
    }),
  )

  const kindStatus = new Map<string, KindRunStatus>()
  specs.forEach((spec, i) => {
    const record = results[i].record
    for (const kind of spec.kinds) kindStatus.set(kind, { ok: record.status === 'ok', truncated: !!record.truncated })
  })
  // The owner is never the subject of a person card.
  // …and a muted pair produces no card, whichever detector raised it.
  const drafts = results
    .flatMap((r) => r.drafts)
    .filter((d) => !(d.personId && selfIds.has(d.personId)))
    .filter((d) => !(d.personId && isMuted(mutes, d.kind, nodeId('person', d.personId))))
  return { drafts, records: results.map((r) => r.record), kindStatus }
}

/** Raw detector output. Ranking and caps are applied when the list is read (`listOpenInsights`). */
export async function runDetectors(db: Db, now = new Date()): Promise<HarnessInsightDraft[]> {
  return (await runDetectorsDetailed(db, now)).drafts
}

/**
 * One card per person. A single contact can trip several detectors at once (silent before a
 * meeting, an old commitment, an unanswered email), and three cards about the same name read as
 * noise. The strongest is shown; the others stay stored and take its place when it closes.
 * Insights with no person (finance, calendar, queues) are untouched.
 */
export function onePerPerson<T extends { personId: string | null; score: number }>(drafts: T[]): T[] {
  const best = new Map<string, T>()
  for (const d of drafts) {
    if (!d.personId) continue
    const cur = best.get(d.personId)
    if (!cur || d.score > cur.score) best.set(d.personId, d)
  }
  return drafts.filter((d) => !d.personId || best.get(d.personId) === d)
}

/** The same rule over a list that is already in display order: the first card per person stays. */
function firstPerPerson<T extends { personId: string | null }>(ranked: T[]): T[] {
  const seen = new Set<string>()
  return ranked.filter((r) => {
    if (!r.personId) return true
    if (seen.has(r.personId)) return false
    seen.add(r.personId)
    return true
  })
}

// ─── Gemini phrasing ───────────────────────────────────────────────────────

function geminiModelId(): string {
  return process.env.GEMINI_MODEL || 'gemini-2.5-flash'
}

function geminiGenerationConfig(): GenerationConfig {
  const model = geminiModelId()
  if (model.startsWith('gemini-3')) {
    const level = (process.env.GEMINI_THINKING_LEVEL || 'high').toLowerCase()
    return { thinkingConfig: { thinkingLevel: level } } as GenerationConfig
  }
  if (model.includes('2.5')) {
    const raw = process.env.GEMINI_THINKING_BUDGET?.trim()
    const budget = raw !== undefined && raw !== '' ? Number(raw) : -1
    return { thinkingConfig: { thinkingBudget: Number.isFinite(budget) ? budget : -1 } } as GenerationConfig
  }
  return {}
}

const PHRASING_PROMPT = `אתה עוזר אישי שמנסח תובנות בעברית עבור מנהל עסוק.

קיבלת רשימת תובנות שזוהו דטרמיניסטית ממספר מקורות (פגישות, וואטסאפ, התחייבויות, פיננסים, מייל).

המשימה שלך: לנסח מחדש כל תובנה כך שתהיה חדה, אישית ומעשית.

חוקים קשיחים:
- אל תמציא עובדות. השתמש אך ורק בנתונים שבתובנה.
- אל תמציא מספרים, תאריכים או שמות שלא מופיעים בקלט. כל מספר בפלט חייב להופיע בקלט בדיוק כפי שהוא.
- title: עד 60 תווים. body: משפט אחד עד שניים, עם המלצה לפעולה.
- שמור על אותו dedupeKey בדיוק.

החזר JSON בלבד במבנה:
{"insights":[{"dedupeKey":"...","title":"...","body":"..."}]}`

function parseJsonBlock(raw: string): unknown {
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/)
  const text = (fenced ? fenced[1] : raw).trim()
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start === -1 || end === -1) throw new Error('no JSON object in response')
  return JSON.parse(text.slice(start, end + 1))
}

/** Numbers the model may write without them being in the facts. */
const PHRASE_NUMBER_ALLOW = new Set(['1:1'])

function draftFacts(d: HarnessInsightDraft): string[] {
  return d.facts ?? factTokens(`${d.title}\n${d.body}`)
}

/** Every digit sequence in the model's text must be one of the draft's facts. */
export function phrasingKeepsFacts(draft: HarnessInsightDraft, text: string): boolean {
  const allowed = new Set([...draftFacts(draft), ...PHRASE_NUMBER_ALLOW])
  return factTokens(text).every((token) => allowed.has(token))
}

export type InsightPhraser = (payload: Array<{ dedupeKey: string; kind: string; title: string; body: string; severity: string }>) => Promise<string>

const geminiPhraser: InsightPhraser = async (payload) => {
  const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY as string)
  const model = genAI.getGenerativeModel({ model: geminiModelId(), generationConfig: geminiGenerationConfig() })
  return (await model.generateContent(`${PHRASING_PROMPT}\n\n${JSON.stringify(payload, null, 2)}`)).response.text()
}

/**
 * Rewords the drafts of kinds marked `phrase` in the registry; every other draft keeps its
 * deterministic Hebrew text. The model only words: it does not rank, and a rewrite that
 * introduces a number the detector did not state is thrown away. With no key, or on any
 * failure, the input comes back untouched.
 */
export async function phraseInsights(
  drafts: HarnessInsightDraft[],
  phraser?: InsightPhraser,
): Promise<{ insights: HarnessInsightDraft[]; model: string | null }> {
  const wanted = drafts.filter((d) => kindConfig(d.kind).phrase && !isBehavioralKind(d.kind))
  if (wanted.length === 0) return { insights: drafts, model: null }
  if (!phraser && !process.env.GEMINI_API_KEY) return { insights: drafts, model: null }

  try {
    const payload = wanted.map((d) => ({ dedupeKey: d.dedupeKey, kind: d.kind, title: d.title, body: d.body, severity: d.severity }))
    const raw = await (phraser ?? geminiPhraser)(payload)
    const parsed = parseJsonBlock(raw) as { insights?: Array<{ dedupeKey?: string; title?: string; body?: string }> }
    const byKey = new Map((parsed.insights ?? []).filter((i) => i.dedupeKey).map((i) => [i.dedupeKey as string, i]))
    const insights = drafts.map((d) => {
      const better = byKey.get(d.dedupeKey)
      if (!better || !kindConfig(d.kind).phrase) return d
      const title = better.title?.trim() || d.title
      const body = better.body?.trim() || d.body
      if (!phrasingKeepsFacts(d, `${title}\n${body}`)) return d
      return { ...d, title, body }
    })
    return { insights, model: phraser ? 'custom' : geminiModelId() }
  } catch (err) {
    console.warn('[harness-reasoner] Gemini phrasing failed, using deterministic text:', err)
    return { insights: drafts, model: null }
  }
}

// ─── Persistence ───────────────────────────────────────────────────────────

function normalizeDraft(d: HarnessInsightDraft): LifecycleDraft {
  return {
    ...d,
    materialKey: [...new Set(d.materialKey ?? defaultMaterialKey(d.sources))].sort(),
    facts: draftFacts(d),
  }
}

/** What a draft asserts, independent of wording: same hash → no need to re-phrase. */
export function insightFactsHash(d: HarnessInsightDraft): string {
  return lifecycleFactsHash(normalizeDraft(d))
}

/**
 * Writes drafts through the lifecycle without clearing anything: a row that did not fire is
 * left as it is. `reasonAndPersist` is the full run; this is for callers that only add.
 */
export async function persistInsights(
  db: Db,
  drafts: HarnessInsightDraft[],
  now = new Date(),
): Promise<{ created: number; updated: number }> {
  if (drafts.length === 0) return { created: 0, updated: 0 }
  const normalized = drafts.map(normalizeDraft)
  const rows = await loadLifecycleRows(db, normalized.map((d) => d.dedupeKey))
  const actions = planLifecycle(rows, normalized, new Map(), now).filter((a) => a.type !== 'retire')
  const counts = await applyLifecycle(db, actions, { now })
  return { created: counts.created, updated: counts.updated + counts.reopened }
}

// ─── Feedback-driven downgrade (spec: agent-episodes) ──────────────────────

export const DOWNGRADE_WINDOW_DAYS = 30
export const DOWNGRADE_MIN_RESOLVED = 6
export const DOWNGRADE_DISMISS_RATE = 0.75

export interface KindStat {
  kind: string
  dismissed: number
  acted: number
  downgraded: boolean
}

/**
 * Per detector kind: how often the owner dismissed vs acted on it in the last 30 days.
 * Only the owner's own closes count, dated by when they closed the card.
 */
export async function insightKindStats(db: Db, now = new Date()): Promise<KindStat[]> {
  const since = new Date(now.getTime() - DOWNGRADE_WINDOW_DAYS * 86400000).toISOString()
  const rows = await db
    .select({
      kind: harnessInsights.kind,
      status: harnessInsights.status,
      closedBy: harnessInsights.closedBy,
      resolvedAt: harnessInsights.resolvedAt,
      updatedAt: harnessInsights.updatedAt,
    })
    .from(harnessInsights)
    .where(inArray(harnessInsights.status, ['dismissed', 'acted']))
  const byKind = new Map<string, { dismissed: number; acted: number }>()
  for (const r of rows) {
    if (r.closedBy === 'system' || (r.resolvedAt ?? r.updatedAt) < since) continue
    const s = byKind.get(r.kind) ?? { dismissed: 0, acted: 0 }
    if (r.status === 'dismissed') s.dismissed++
    else s.acted++
    byKind.set(r.kind, s)
  }
  return [...byKind.entries()].map(([kind, s]) => {
    const total = s.dismissed + s.acted
    return {
      kind,
      ...s,
      downgraded: total >= DOWNGRADE_MIN_RESOLVED && s.dismissed / total >= DOWNGRADE_DISMISS_RATE,
    }
  })
}

const SEVERITY_DOWN: Record<InsightSeverity, InsightSeverity> = { urgent: 'attention', attention: 'info', info: 'info' }

export function applyDowngrades(drafts: HarnessInsightDraft[], stats: KindStat[]): HarnessInsightDraft[] {
  const down = new Set(stats.filter((s) => s.downgraded).map((s) => s.kind))
  return drafts.map((d) => (down.has(d.kind) ? { ...d, severity: SEVERITY_DOWN[d.severity] } : d))
}

export interface ReasonOptions {
  /** Hourly run: reword only cards whose facts changed. */
  phraseChangedOnly?: boolean
  narrativeWriter?: NarrativeWriter
  phraser?: InsightPhraser
  trigger?: HarnessRunTrigger
}

/**
 * One reasoner run: take the lock, detect, decide each card's fate, word what will be shown,
 * write, and leave a record of what happened — including which detectors could not answer.
 */
export async function reasonAndPersist(db: Db, now = new Date(), options: ReasonOptions = {}): Promise<ReasonResult> {
  const trigger = options.trigger ?? (options.phraseChangedOnly ? 'cron_hourly' : 'manual')
  const startedReal = Date.now()
  // The run's own clock: `now` may be a replayed instant, so the end is `now` plus the time actually spent.
  const finishedAt = () => new Date(now.getTime() + (Date.now() - startedReal))
  const runId = await beginRun(db, { trigger, lock: 'reason', now })
  if (!runId) {
    return { insights: [], created: 0, updated: 0, reopened: 0, retired: 0, woken: 0, model: null, runId: null, status: 'skipped_locked', detectors: [] }
  }
  let records: DetectorRunRecord[] = []
  try {
    const migrating = await lifecycleMigrationPending(db)
    if (migrating) await seedLifecycleFields(db)

    // A task closed anywhere closes its commitment before the detectors look.
    await reconcileCommitmentsWithTasks(db, now).catch((err) => console.warn('[harness-reasoner] commitment reconcile failed', err))
    const overrides = await readDetectorModeOverrides(db)
    const modeOf = (kind: string): DetectorMode => effectiveMode(overrides, kind)

    const stats = await insightKindStats(db, now)
    const detected = await runDetectorsDetailed(db, now, options.narrativeWriter)
    records = detected.records
    // A kind the owner switched off produces nothing; its open cards then clear like any other.
    const drafts = applyDowngrades(detected.drafts, stats)
      .filter((d) => modeOf(d.kind) !== 'off')
      .map(normalizeDraft)

    const rows = await loadLifecycleRows(db, drafts.map((d) => d.dedupeKey))
    const actions = planLifecycle(rows, drafts, detected.kindStatus, now, await legacyClosedAtForDrafts(db, drafts))

    // Word only what will be seen: open, live cards of the kinds that are phrased at all.
    const text = new Map<string, { title: string; body: string }>()
    const toPhrase: LifecycleDraft[] = []
    for (const action of actions) {
      if (!leavesOpen(action)) continue
      const cfg = kindConfig(action.draft.kind)
      if (!cfg.phrase || modeOf(action.draft.kind) !== 'live') continue
      const stored = action.type === 'insert' ? null : action.row
      const unchanged = !!stored?.factsHash && stored.factsHash === lifecycleFactsHash(action.draft)
      if (unchanged && options.phraseChangedOnly && stored) text.set(action.draft.dedupeKey, { title: stored.title, body: stored.body })
      else toPhrase.push(action.draft)
    }
    const phrased = await phraseInsights(toPhrase, options.phraser)
    for (const d of phrased.insights) text.set(d.dedupeKey, { title: d.title, body: d.body })

    const counts = await applyLifecycle(db, actions, {
      now,
      text,
      silent: migrating,
      modeOf: (kind) => (modeOf(kind) === 'shadow' ? 'shadow' : 'live'),
    })
    if (migrating) await markLifecycleMigrated(db, now)

    const { visible, hiddenByCuts } = await countVisible(db, now)
    const partial = records.some((r) => r.status === 'error' || r.status === 'skipped_dependency')
    const status = partial ? 'partial' : 'ok'
    await finishRun(db, runId, { status, detectors: records, counts: { ...counts, hiddenByCuts, visible }, model: phrased.model, now: finishedAt() })
    await writeHarnessStamp(db, 'harnessReasonedAt', now.toISOString())
    if (!options.phraseChangedOnly) await pruneRuns(db, now).catch((err) => console.warn('[harness-reasoner] run prune failed', err))
    if (!options.phraseChangedOnly) await pruneClosedMaterial(db).catch((err) => console.warn('[harness-reasoner] closed-material prune failed', err))
    return { insights: detected.drafts, ...counts, model: phrased.model, runId, status, detectors: records }
  } catch (err) {
    await finishRun(db, runId, { status: 'failed', detectors: records, error: errorText(err), now: finishedAt() }).catch(() => undefined)
    throw err
  }
}

// ─── Owner actions ─────────────────────────────────────────────────────────

export type InsightActionResult = 'ok' | 'not_found' | 'not_open'
export type DismissReason = 'wrong' | 'not_relevant'

/** Kinds whose expiry is a real deadline (the meeting, the filing day): a snooze may not outlive it. */
const DEADLINE_KINDS = new Set(['vat_filing_window', 'calendar_overload', 'silent_before_meeting', 'unanswered_thread'])

async function closeByOwner(
  db: Db,
  id: string,
  status: 'acted' | 'dismissed',
  reason: 'acted' | DismissReason,
  now: Date,
): Promise<InsightActionResult> {
  const [row] = await db
    .select({
      status: harnessInsights.status,
      materialKey: harnessInsights.materialKey,
      closedMaterialKey: harnessInsights.closedMaterialKey,
    })
    .from(harnessInsights)
    .where(eq(harnessInsights.id, id))
  if (!row) return 'not_found'
  if (row.status !== 'open' && row.status !== 'snoozed') return 'not_open'
  const nowIso = now.toISOString()
  // Remember everything the owner has closed on this card, so only something new can bring it back.
  const closed = [...new Set([...(parseIdList(row.closedMaterialKey) ?? []), ...(parseIdList(row.materialKey) ?? [])])].sort()
  await db
    .update(harnessInsights)
    .set({
      status,
      closedBy: 'owner',
      closedReason: reason,
      resolvedAt: nowIso,
      closedMaterialKey: JSON.stringify(closed),
      snoozedUntil: null,
      updatedAt: nowIso,
    })
    .where(eq(harnessInsights.id, id))
  return 'ok'
}

export function markInsightActed(db: Db, id: string, now = new Date()): Promise<InsightActionResult> {
  return closeByOwner(db, id, 'acted', 'acted', now)
}

export function dismissInsight(db: Db, id: string, reason: DismissReason = 'not_relevant', now = new Date()): Promise<InsightActionResult> {
  return closeByOwner(db, id, 'dismissed', reason, now)
}

/** "Not now": the card sleeps and its facts keep refreshing. It is not a verdict on the card. */
export async function snoozeInsight(db: Db, id: string, days: number, now = new Date()): Promise<InsightActionResult> {
  const [row] = await db
    .select({ status: harnessInsights.status, kind: harnessInsights.kind, expiresAt: harnessInsights.expiresAt })
    .from(harnessInsights)
    .where(eq(harnessInsights.id, id))
  if (!row) return 'not_found'
  if (row.status !== 'open' && row.status !== 'snoozed') return 'not_open'
  let until = new Date(now.getTime() + days * 86400000).toISOString()
  if (DEADLINE_KINDS.has(row.kind) && row.expiresAt && row.expiresAt < until) until = row.expiresAt
  await db
    .update(harnessInsights)
    .set({ status: 'snoozed', snoozedUntil: until, updatedAt: now.toISOString() })
    .where(eq(harnessInsights.id, id))
  return 'ok'
}

// ─── Reading ───────────────────────────────────────────────────────────────

export interface StoredInsight {
  id: string
  kind: string
  title: string
  body: string
  severity: string
  score: number
  personId: string | null
  sources: InsightSource[]
  generatedAt: string
  /** ISO timestamp of the last push that included this insight; null = never pushed. */
  notifiedAt: string | null
  tier: InsightTier
  episode: number
  /** The card was closed before and came back. */
  reopened: boolean
  /** Items on the card that were not there when the owner last closed it. */
  newItemIds: string[]
  firstSeenAt: string | null
  pushAttempts: number
  /** Commitments the card is about: "טיפלתי" can close them too. */
  commitmentCount: number
}

const SEVERITY_RANK: Record<string, number> = { info: 0, attention: 1, urgent: 2 }

/** Deterministic order: severity, then score, then the card that has waited longest. */
function byRank(
  a: { severity: string; score: number; firstSeenAt: string | null; id: string },
  b: { severity: string; score: number; firstSeenAt: string | null; id: string },
): number {
  return (
    (SEVERITY_RANK[b.severity] ?? 0) - (SEVERITY_RANK[a.severity] ?? 0) ||
    b.score - a.score ||
    (a.firstSeenAt ?? '').localeCompare(b.firstSeenAt ?? '') ||
    a.id.localeCompare(b.id)
  )
}

/**
 * The view over what is stored: one structural card per person, a ceiling on the list, and a
 * ceiling on behavioral cards. Everything the detectors found stays in the table; this only
 * decides what is shown, so a card that loses here is not retired and returns when it wins.
 */
export function applyReadCuts<T extends { kind: string; personId: string | null; severity: string; score: number; firstSeenAt: string | null; id: string }>(
  rows: T[],
): T[] {
  const ranked = [...rows].sort(byRank)
  const structural = firstPerPerson(ranked.filter((r) => !isBehavioralKind(r.kind))).slice(0, MAX_INSIGHTS)
  const narrative = ranked.filter((r) => r.kind === NARRATIVE_KIND)
  const behavioral = ranked.filter((r) => isBehavioralKind(r.kind) && r.kind !== NARRATIVE_KIND).slice(0, MAX_BEHAVIORAL_DRAFTS)
  return [...structural, ...behavioral, ...narrative].sort(byRank)
}

async function loadOpenLive(db: Db, now: Date, personId?: string) {
  const nowIso = now.toISOString()
  const rows = await db
    .select()
    .from(harnessInsights)
    .where(and(
      eq(harnessInsights.status, 'open'),
      eq(harnessInsights.mode, 'live'),
      ...(personId ? [eq(harnessInsights.personId, personId)] : []),
    ))
  return rows.filter((r) => !r.expiresAt || r.expiresAt > nowIso)
}

/** How many open live cards the dashboard shows after the cuts, and how many the cuts hide. */
async function countVisible(db: Db, now: Date): Promise<{ visible: number; hiddenByCuts: number }> {
  const rows = await loadOpenLive(db, now)
  const visible = applyReadCuts(rows.map((r) => ({ ...r, firstSeenAt: r.firstSeenAt ?? null }))).length
  return { visible, hiddenByCuts: rows.length - visible }
}

/**
 * Open, live, unexpired insights in display order. The read-time cuts apply unless one person
 * is asked for: a person's own page shows every card about them.
 */
export async function listOpenInsights(
  db: Db,
  options: {
    limit?: number
    severity?: InsightSeverity
    now?: Date
    personId?: string
    tier?: InsightTier
    /** False = every open live card, without one-per-person and the ceilings (what may be pushed). */
    cuts?: boolean
  } = {},
): Promise<StoredInsight[]> {
  const rows = (await loadOpenLive(db, options.now ?? new Date(), options.personId)).map((r) => ({ ...r, firstSeenAt: r.firstSeenAt ?? null }))
  const visible = options.personId || options.cuts === false ? [...rows].sort(byRank) : applyReadCuts(rows)
  const minRank = options.severity ? SEVERITY_RANK[options.severity] ?? 0 : 0

  return visible
    .filter((r) => (SEVERITY_RANK[r.severity] ?? 0) >= minRank)
    .filter((r) => !options.tier || r.tier === options.tier)
    .slice(0, options.limit ?? 20)
    .map((r) => {
      const closed = parseIdList(r.closedMaterialKey)
      const closedSet = new Set(closed ?? [])
      return {
        id: r.id,
        kind: r.kind,
        title: r.title,
        body: r.body,
        severity: r.severity,
        score: r.score,
        personId: r.personId,
        sources: parseSources(r.sources),
        generatedAt: r.generatedAt,
        notifiedAt: r.notifiedAt ?? null,
        tier: (r.tier === 'maintenance' ? 'maintenance' : 'insight') as InsightTier,
        episode: r.episode ?? 1,
        reopened: (r.episode ?? 1) > 1,
        newItemIds: closed && closed.length > 0 ? (parseIdList(r.materialKey) ?? []).filter((id) => !closedSet.has(id)) : [],
        firstSeenAt: r.firstSeenAt,
        pushAttempts: r.pushAttempts ?? 0,
        commitmentCount: (parseIdList(r.materialKey) ?? []).filter((id) => id.startsWith('commitment:')).length,
      }
    })
}

/** Record the first time a card was put in front of the owner (the widget, or a push). */
export async function markInsightsShown(db: Db, ids: string[], now = new Date()): Promise<void> {
  if (ids.length === 0) return
  await db
    .update(harnessInsights)
    .set({ firstShownAt: now.toISOString() })
    .where(and(inArray(harnessInsights.id, ids), isNull(harnessInsights.firstShownAt)))
}

function parseSources(raw: string | null): InsightSource[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as InsightSource[]) : []
  } catch {
    return []
  }
}

/**
 * A commitment was closed at its source. Take it off every open card; a card with nothing
 * left to be about is closed by the system (so it does not count as the owner dismissing it).
 */
export async function closeInsightsForCommitment(db: Db, commitmentId: string, now = new Date()): Promise<void> {
  const target = `commitment:${commitmentId}`
  const open = await db
    .select({ id: harnessInsights.id, sources: harnessInsights.sources, materialKey: harnessInsights.materialKey })
    .from(harnessInsights)
    .where(inArray(harnessInsights.status, ['open', 'snoozed']))
  const nowIso = now.toISOString()
  for (const row of open) {
    const sources = parseSources(row.sources)
    const material = parseIdList(row.materialKey) ?? defaultMaterialKey(sources)
    if (!material.includes(target) && !sources.some((s) => s.nodeId === target)) continue
    const left = material.filter((id) => id !== target)
    const keptSources = JSON.stringify(sources.filter((s) => s.nodeId !== target))
    if (left.length === 0) {
      await db
        .update(harnessInsights)
        .set({
          status: 'retired',
          closedBy: 'system',
          closedReason: 'source_closed',
          resolvedAt: nowIso,
          snoozedUntil: null,
          materialKey: '[]',
          sources: keptSources,
          updatedAt: nowIso,
        })
        .where(eq(harnessInsights.id, row.id))
    } else {
      await db
        .update(harnessInsights)
        .set({ materialKey: JSON.stringify(left), sources: keptSources })
        .where(eq(harnessInsights.id, row.id))
    }
  }
}

/** Urgent cards (up to 5) plus unpushed situation-level attention (up to 3). Person attention stays on the dashboard. */
export function selectInsightsToPush<T extends { severity: string; kind: string; notifiedAt: string | null }>(
  insights: T[],
): T[] {
  // Behavioral kinds have their own gentler channel (behavioral-push.ts); never push their text here.
  const unpushed = insights.filter((insight) => !insight.notifiedAt && !isBehavioralKind(insight.kind))
  const urgent = unpushed.filter((insight) => insight.severity === 'urgent').slice(0, 5)
  const attention = unpushed
    .filter((insight) => insight.severity === 'attention' && SITUATION_KIND_SET.has(insight.kind))
    .slice(0, 3)
  return [...urgent, ...attention]
}

/** Hebrew lines for the morning brief. */
export function formatInsightLines(insights: Pick<StoredInsight, 'severity' | 'title' | 'body'>[]): string[] {
  return insights.map((i) => `${i.severity === 'urgent' ? '❗' : '•'} ${i.title} — ${i.body}`)
}

export interface ShadowInsight {
  id: string
  kind: string
  title: string
  body: string
  severity: string
  status: string
  lastFiredAt: string | null
  /** The owner's judgement of this shadow card, if any. */
  verdict: 'useful' | 'not_useful' | null
}

/** What the shadow detectors would have shown, for the owner to judge before switching one on. */
export async function listShadowInsights(db: Db, days = 14, now = new Date()): Promise<ShadowInsight[]> {
  const since = new Date(now.getTime() - days * 86400000).toISOString()
  const rows = await db.select().from(harnessInsights).where(eq(harnessInsights.mode, 'shadow'))
  return rows
    .filter((r) => (r.lastFiredAt ?? r.generatedAt) >= since)
    .sort((a, b) => (b.lastFiredAt ?? b.generatedAt).localeCompare(a.lastFiredAt ?? a.generatedAt))
    .slice(0, 100)
    .map((r) => ({ id: r.id, kind: r.kind, title: r.title, body: r.body, severity: r.severity, status: r.status, lastFiredAt: r.lastFiredAt ?? r.generatedAt, verdict: (r.shadowVerdict as 'useful' | 'not_useful' | null) ?? null }))
}
