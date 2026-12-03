/**
 * Detectors rewritten for harness-hardening phase 2 (spec section G).
 *
 * Each one replaces a rule that described an ordinary day or an ordinary relationship as a
 * problem. The common idea: measure against the owner's own baseline and the facts of the
 * relationship, never against a constant, and never read "no data" as "something is wrong".
 */
import { and, desc, eq, gte, inArray, isNull, lte, not } from 'drizzle-orm'
import {
  commitments,
  financeTransactions,
  meetingAnalyses,
  meetingPeople,
  meetings,
  people,
  personEmailThreads,
  projects,
  salesDocuments,
  tasks,
  type getDb,
} from '@ak-system/database'
import { addDays, daysBetween, localDay, localDayStartIso } from '../lib/local-day'
import { getOwnerEmails, isSelfPersonName } from '../lib/self-identity'
import { ASK_TEXT, senderEmail } from './email-reply-need'
import { isMuted } from './harness-feedback'
import { nodeId } from './harness-context'
import { getOwnerProfile } from './owner-profile'
import { listAffiliations } from './person-workspaces'
import { loadAttention, otherAttendeeCount } from './relationship-attention'
import { taskHarnessFields } from './task-harness-fields'
import { loadWorldMap, worldOf } from './world-scope'
import type { SourceStates } from './harness-sources'
import type { HarnessInsightDraft, InsightSeverity, WaitingConversations } from './harness-reasoner'

type Db = ReturnType<typeof getDb>

export interface DetectorBase {
  db: Db
  /** The owner's local day. */
  today: string
  /** `today` + the look-ahead window. */
  horizon: string
  now: Date
  selfIds: Set<string>
  /** `kind|entityNodeId` pairs the owner muted. */
  mutes: Set<string>
  /** Relationship attention for every confirmed person, loaded once per run. */
  attention: () => Promise<Awaited<ReturnType<typeof loadAttention>>>
  /** The owner's mode for a kind. */
  modeOf: (kind: string) => 'live' | 'shadow' | 'off'
  /** Which inputs of the harness are alive right now. */
  sources: SourceStates
}

const STALE_COMMITMENT_DAYS = 21
const DUE_WINDOW_DAYS = 7
/** Worlds where a missed date is somebody's problem at work. */
const WORK_WORLD_KINDS = new Set(['employer', 'own_company'])
const SILENCE_MIN_DAYS = 14
/** Silence means twice the usual gap with this person, not a fixed number of days. */
const SILENCE_GAP_FACTOR = 2
/** A meeting with more people than this is not a conversation with any one of them. */
const SILENCE_MAX_ATTENDEES = 4
const UNANSWERED_MIN_DAYS = 5
const UNANSWERED_MAX_DAYS = 21
const FOLLOWTHROUGH_MIN_AGE_DAYS = 2
const FOLLOWTHROUGH_LOOKBACK_DAYS = 14
const OVERLOAD_BASELINE_WEEKS = 8
const OVERLOAD_ABOVE_MEDIAN = 2
/** Below this many meetings a day is never "full", whatever the baseline says. */
const OVERLOAD_MIN_MEETINGS = 4
const PROJECT_QUIET_DAYS = 21
const PROJECT_LOOKBACK_DAYS = 90
const PROJECT_MIN_PRIOR_ACTIVITY = 5
const SPEND_SPIKE_RATIO = 1.4
const TASK_STALLED_DAYS = 21
const QUOTE_SOON_DAYS = 7
/** After this long past its date a quote is history, not a reminder. */
const QUOTE_PAST_DAYS = 30
const QUOTE_MEETING_AHEAD_DAYS = 14
const CHASE_URGENT_DAYS = 7

function shortDate(iso: string): string {
  const [, m, d] = iso.slice(0, 10).split('-')
  return m && d ? `${Number(d)}.${Number(m)}` : iso
}

function inDueWindow(due: string | null, today: string): boolean {
  if (!due) return false
  const day = due.slice(0, 10)
  return day >= addDays(today, -DUE_WINDOW_DAYS) && day <= addDays(today, DUE_WINDOW_DAYS)
}

async function inChunks<T>(ids: string[], load: (chunk: string[]) => Promise<T[]>): Promise<T[]> {
  const out: T[] = []
  for (let i = 0; i < ids.length; i += 200) out.push(...(await load(ids.slice(i, i + 200))))
  return out
}

// ─── stale_commitment — one card per person ────────────────────────────────

/**
 * Open promises that have been standing for three weeks, one card per person.
 *
 * Age alone never makes a card urgent. A card is urgent only when a date has actually passed
 * and the promise belongs to a work world; a personal errand tops out at "attention".
 * The world of a commitment is its task's, else its source meeting's, else the person's.
 */
export async function detectStaleCommitments(ctx: DetectorBase): Promise<HarnessInsightDraft[]> {
  const { db, today } = ctx
  const cutoff = localDayStartIso(addDays(today, -STALE_COMMITMENT_DAYS + 1))
  const rows = (
    await db
      .select({
        id: commitments.id,
        personId: commitments.personId,
        senderName: commitments.senderName,
        content: commitments.content,
        owner: commitments.owner,
        createdAt: commitments.createdAt,
        dueInferred: commitments.dueInferred,
        taskId: commitments.taskId,
        source: commitments.source,
        sourceId: commitments.sourceId,
      })
      .from(commitments)
      .where(and(eq(commitments.status, 'accepted'), lte(commitments.createdAt, cutoff)))
      .orderBy(commitments.createdAt)
  )
    .filter((r) => !(r.personId && ctx.selfIds.has(r.personId)) && !isSelfPersonName(r.senderName))
    // A promise of mine with a near date and no task is the `commitment_due_no_task` card.
    .filter((r) => !(r.taskId == null && inDueWindow(r.dueInferred, today)))
    // Once the "promise became a task and never started" card is live, a commitment with a task
    // belongs to that card. Until then it stays here, so nothing drops off the dashboard.
    .filter((r) => !(r.taskId != null && ctx.modeOf('promise_task_stalled') === 'live'))
  if (rows.length === 0) return []

  const personIds = [...new Set(rows.map((r) => r.personId).filter((id): id is string => !!id))]
  const nameById = new Map(
    (await inChunks(personIds, (chunk) => db.select({ id: people.id, name: people.name }).from(people).where(inArray(people.id, chunk)))).map(
      (p) => [p.id, p.name] as const,
    ),
  )

  // World of each commitment: task → source meeting → person.
  const worldMap = await loadWorldMap(db)
  const kindOfWorld = new Map(worldMap.worlds.map((w) => [w.id, w.kind]))
  const taskIds = [...new Set(rows.map((r) => r.taskId).filter((id): id is string => !!id))]
  const taskWorkspace = new Map(
    (await inChunks(taskIds, (chunk) => db.select({ id: tasks.id, workspaceId: tasks.workspaceId }).from(tasks).where(inArray(tasks.id, chunk)))).map(
      (t) => [t.id, t.workspaceId] as const,
    ),
  )
  const meetingIds = [
    ...new Set(rows.filter((r) => (r.source === 'meeting_analysis' || r.source === 'voice') && r.sourceId).map((r) => r.sourceId as string)),
  ]
  const meetingWorkspace = new Map(
    (
      await inChunks(meetingIds, (chunk) => db.select({ id: meetings.id, workspaceId: meetings.workspaceId }).from(meetings).where(inArray(meetings.id, chunk)))
    ).map((m) => [m.id, m.workspaceId] as const),
  )
  const affiliations = await listAffiliations(db, personIds)
  const isWork = (r: (typeof rows)[number]): boolean => {
    const workspaceId =
      (r.taskId ? taskWorkspace.get(r.taskId) : null) ??
      (r.sourceId ? meetingWorkspace.get(r.sourceId) : null) ??
      (r.personId ? affiliations.get(r.personId)?.[0]?.workspaceId : null) ??
      null
    const world = worldOf(worldMap, workspaceId)
    return !!world && WORK_WORLD_KINDS.has(kindOfWorld.get(world) ?? '')
  }

  const groups = new Map<string, typeof rows>()
  for (const r of rows) {
    const sender = r.senderName?.trim()
    const key = r.personId ?? (sender ? `sender:${sender}` : 'unassigned')
    groups.set(key, [...(groups.get(key) ?? []), r])
  }

  const out: HarnessInsightDraft[] = []
  for (const [key, list] of groups) {
    const personId = list[0].personId
    if (personId && isMuted(ctx.mutes, 'stale_commitment', nodeId('person', personId))) continue
    const who = personId ? nameById.get(personId) ?? list[0].senderName : list[0].senderName
    const oldestAge = daysBetween(localDay(list[0].createdAt), today)
    const overdueAtWork = list.some((r) => !!r.dueInferred && r.dueInferred.slice(0, 10) < today && isWork(r))
    const severity: InsightSeverity = overdueAtWork ? 'urgent' : 'attention'
    const line = (r: (typeof rows)[number]) => `${r.owner === 'me' ? 'אתה הבטחת' : 'הובטח לך'}: ${r.content.slice(0, 80)}`
    const label = who ?? 'ללא שיוך'
    out.push({
      kind: 'stale_commitment',
      title:
        list.length === 1
          ? `התחייבות פתוחה ${oldestAge} ימים · ${label}`
          : `${label} — ${list.length} התחייבויות פתוחות, הוותיקה ${oldestAge} ימים`,
      body: `${list.slice(0, 2).map(line).join(' · ')}${overdueAtWork ? ' · עבר המועד' : ''}`,
      severity,
      score: Math.min(1, 0.4 + Math.min(list.length, 5) * 0.05 + Math.min(oldestAge, 100) / 250 + (overdueAtWork ? 0.2 : 0)),
      personId,
      sources: [
        ...(personId && who ? [{ nodeId: nodeId('person', personId), kind: 'person', label: who }] : []),
        ...list.slice(0, 3).map((r) => ({ nodeId: nodeId('commitment', r.id), kind: 'commitment', label: r.content.slice(0, 60) })),
      ],
      materialKey: list.map((r) => nodeId('commitment', r.id)),
      dedupeKey: `stale_commitment:${key}`,
      ttlDays: 14,
    })
  }
  return out
}

// ─── silent_before_meeting ─────────────────────────────────────────────────

/**
 * A small meeting with someone the owner normally talks to, who has gone unusually quiet.
 *
 * Fires only when the relationship is thick enough to have a rhythm, there is a recorded last
 * contact, and the gap is at least twice that rhythm (never under two weeks). "No recorded
 * contact" is not silence: it usually means the channel is not connected.
 */
export async function detectSilentBeforeMeeting(ctx: DetectorBase): Promise<HarnessInsightDraft[]> {
  const { db, today, horizon } = ctx
  const upcoming = await db
    .select({ id: meetings.id, title: meetings.title, date: meetings.date, calendarParticipants: meetings.calendarParticipants })
    .from(meetings)
    .where(and(gte(meetings.date, today), lte(meetings.date, horizon)))
    .orderBy(meetings.date)
  if (upcoming.length === 0) return []

  const links = await inChunks(upcoming.map((m) => m.id), (chunk) =>
    db.select({ meetingId: meetingPeople.meetingId, personId: meetingPeople.personId }).from(meetingPeople).where(inArray(meetingPeople.meetingId, chunk)),
  )
  const allPersonIds = [...new Set(links.map((l) => l.personId))]
  if (allPersonIds.length === 0) return []
  const peopleRows = await inChunks(allPersonIds, (chunk) =>
    db.select({ id: people.id, name: people.name, status: people.status }).from(people).where(inArray(people.id, chunk)),
  )
  const nameById = new Map(peopleRows.map((p) => [p.id, p.name]))
  const confirmed = new Set(peopleRows.filter((p) => p.status === 'confirmed').map((p) => p.id))

  // The earliest small meeting per person.
  const meetingFor = new Map<string, (typeof upcoming)[number]>()
  for (const meeting of upcoming) {
    const linked = links.filter((l) => l.meetingId === meeting.id)
    const names = linked.map((l) => nameById.get(l.personId) ?? '').filter(Boolean)
    if (otherAttendeeCount(names, meeting.calendarParticipants) > SILENCE_MAX_ATTENDEES) continue
    for (const link of linked) {
      if (ctx.selfIds.has(link.personId) || !confirmed.has(link.personId)) continue
      if (!meetingFor.has(link.personId)) meetingFor.set(link.personId, meeting)
    }
  }
  const candidates = [...meetingFor.keys()].filter((id) => !isMuted(ctx.mutes, 'silent_before_meeting', nodeId('person', id)))
  if (candidates.length === 0) return []

  const attention = await ctx.attention()
  const openCommitments = await inChunks(candidates, (chunk) =>
    db
      .select({ id: commitments.id, personId: commitments.personId, content: commitments.content, owner: commitments.owner })
      .from(commitments)
      .where(and(eq(commitments.status, 'accepted'), inArray(commitments.personId, chunk))),
  )

  const out: HarnessInsightDraft[] = []
  for (const personId of candidates) {
    const a = attention.get(personId)
    // `status` is null when there is too little history to know this person's rhythm.
    if (!a || a.status === null || !a.lastContact) continue
    // No channel the harness can see, and too few meetings: "quiet" would be a guess.
    if (!a.canClaimSilence) continue
    const silentDays = daysBetween(a.lastContact.date, today)
    const threshold = Math.max(SILENCE_MIN_DAYS, SILENCE_GAP_FACTOR * a.expectedGapDays)
    if (silentDays < threshold) continue

    const meeting = meetingFor.get(personId) as (typeof upcoming)[number]
    const name = nameById.get(personId) as string
    const theirs = openCommitments.filter((c) => c.personId === personId)
    const owed = theirs.filter((c) => c.owner === 'me').length
    out.push({
      kind: 'silent_before_meeting',
      title: `${name} — פגישה ב-${shortDate(meeting.date)} אחרי שתיקה`,
      body: [
        `אין קשר ${silentDays} ימים (בדרך כלל כל ${a.expectedGapDays})`,
        theirs.length > 0 ? `${theirs.length} התחייבויות פתוחות${owed > 0 ? ` (${owed} שלך)` : ''}` : null,
        `פגישה: ${meeting.title}`,
        // A channel that exists for this person but is not syncing may hold the message that breaks the silence.
        a.blindChannels.length > 0 ? `לא נבדק: ${a.blindChannels.join(', ')}` : null,
      ]
        .filter(Boolean)
        .join(' · '),
      severity: owed > 0 ? 'urgent' : 'attention',
      score: Math.min(1, 0.55 + Math.min(theirs.length, 3) * 0.1 + (owed > 0 ? 0.15 : 0)),
      personId,
      sources: [
        { nodeId: nodeId('person', personId), kind: 'person', label: name },
        { nodeId: nodeId('meeting', meeting.id), kind: 'meeting', label: meeting.title },
        ...theirs.slice(0, 3).map((c) => ({ nodeId: nodeId('commitment', c.id), kind: 'commitment', label: c.content.slice(0, 60) })),
      ],
      materialKey: [nodeId('meeting', meeting.id)],
      dedupeKey: `silent_before_meeting:${personId}`,
      ttlDays: Math.max(1, daysBetween(today, meeting.date) + 1),
    })
  }
  return out
}

// ─── unanswered_thread ─────────────────────────────────────────────────────

/**
 * The owner asked something by mail, got no answer for a week or three, and is about to meet
 * the person. One card per person. Decided from who wrote last and what the message says —
 * no classifier involved.
 */
export async function detectUnansweredThread(ctx: DetectorBase): Promise<HarnessInsightDraft[]> {
  const { db, today, horizon } = ctx
  const upcoming = await db
    .select({ id: meetings.id, title: meetings.title, date: meetings.date })
    .from(meetings)
    .where(and(gte(meetings.date, today), lte(meetings.date, horizon)))
    .orderBy(meetings.date)
  if (upcoming.length === 0) return []
  const links = await inChunks(upcoming.map((m) => m.id), (chunk) =>
    db.select({ meetingId: meetingPeople.meetingId, personId: meetingPeople.personId }).from(meetingPeople).where(inArray(meetingPeople.meetingId, chunk)),
  )
  const meetingFor = new Map<string, (typeof upcoming)[number]>()
  for (const meeting of upcoming) {
    for (const link of links.filter((l) => l.meetingId === meeting.id)) {
      if (!ctx.selfIds.has(link.personId) && !meetingFor.has(link.personId)) meetingFor.set(link.personId, meeting)
    }
  }
  const personIds = [...meetingFor.keys()].filter((id) => !isMuted(ctx.mutes, 'unanswered_thread', nodeId('person', id)))
  if (personIds.length === 0) return []

  const oldest = addDays(today, -UNANSWERED_MAX_DAYS)
  const newest = addDays(today, -UNANSWERED_MIN_DAYS)
  const ownerEmails = getOwnerEmails()
  const threads = (
    await inChunks(personIds, (chunk) =>
      db
        .select({
          id: personEmailThreads.id,
          gmailThreadId: personEmailThreads.gmailThreadId,
          personId: personEmailThreads.personId,
          accountEmail: personEmailThreads.accountEmail,
          from: personEmailThreads.from,
          subject: personEmailThreads.subject,
          snippet: personEmailThreads.snippet,
          date: personEmailThreads.date,
        })
        .from(personEmailThreads)
        .where(and(inArray(personEmailThreads.personId, chunk), gte(personEmailThreads.date, addDays(oldest, -1))))
        .orderBy(desc(personEmailThreads.date)),
    )
  ).filter((t) => {
    const day = localDay(t.date)
    if (day < oldest || day > newest) return false
    const sender = senderEmail(t.from)
    const mine = !!sender && (ownerEmails.has(sender) || sender === t.accountEmail.toLowerCase())
    return mine && ASK_TEXT.test(t.snippet ?? '')
  })
  if (threads.length === 0) return []

  const nameById = new Map(
    (await inChunks(personIds, (chunk) => db.select({ id: people.id, name: people.name }).from(people).where(and(inArray(people.id, chunk), eq(people.status, 'confirmed'))))).map(
      (p) => [p.id, p.name] as const,
    ),
  )
  const out: HarnessInsightDraft[] = []
  for (const personId of personIds) {
    const name = nameById.get(personId)
    const mine = threads.filter((t) => t.personId === personId)
    if (!name || mine.length === 0) continue
    const meeting = meetingFor.get(personId) as (typeof upcoming)[number]
    out.push({
      kind: 'unanswered_thread',
      title:
        mine.length === 1
          ? `שאלת את ${name} במייל ולא נענית — פגישה ב-${shortDate(meeting.date)}`
          : `${mine.length} מיילים ל${name} בלי מענה — פגישה ב-${shortDate(meeting.date)}`,
      body: mine.slice(0, 2).map((t) => `"${t.subject.slice(0, 60)}" מ-${shortDate(localDay(t.date))}`).join(' · '),
      severity: 'attention',
      score: Math.min(0.8, 0.55 + mine.length * 0.05),
      personId,
      sources: [
        { nodeId: nodeId('person', personId), kind: 'person', label: name },
        ...mine.slice(0, 2).map((t) => ({ nodeId: nodeId('email_thread', t.id), kind: 'email_thread', label: t.subject.slice(0, 60) })),
        { nodeId: nodeId('meeting', meeting.id), kind: 'meeting', label: meeting.title },
      ],
      materialKey: mine.map((t) => nodeId('email_thread', t.id)),
      dedupeKey: `unanswered_thread:${personId}`,
      ttlDays: Math.max(1, daysBetween(today, meeting.date) + 1),
    })
  }
  return out
}

// ─── meeting_no_followthrough ──────────────────────────────────────────────

export interface Followthrough {
  meetings: { id: string; title: string; date: string; items: string[] }[]
  /** Proposed commitments that belong to these meetings: the pile card must not count them again. */
  commitmentIds: Set<string>
}

interface AnalysisItem {
  content?: unknown
  taskId?: unknown
  dismissed?: unknown
  done?: unknown
  commitmentId?: unknown
}

/**
 * Meetings whose analysis named something to do, and two days later nobody did anything with
 * it: no task, not dismissed, and its commitment (if any) still waiting for a decision.
 * A meeting with no analysis, or one whose items were all handled, is not unfinished.
 */
export async function loadFollowthrough(db: Db, today: string): Promise<Followthrough> {
  const recent = await db
    .select({ id: meetings.id, title: meetings.title, date: meetings.date })
    .from(meetings)
    .where(and(gte(meetings.date, addDays(today, -FOLLOWTHROUGH_LOOKBACK_DAYS)), lte(meetings.date, today)))
  if (recent.length === 0) return { meetings: [], commitmentIds: new Set() }

  const analyses = await inChunks(recent.map((m) => m.id), (chunk) =>
    db
      .select({ meetingId: meetingAnalyses.meetingId, actionItemsJson: meetingAnalyses.actionItemsJson, createdAt: meetingAnalyses.createdAt })
      .from(meetingAnalyses)
      .where(and(inArray(meetingAnalyses.meetingId, chunk), eq(meetingAnalyses.status, 'completed')))
      .orderBy(desc(meetingAnalyses.createdAt)),
  )
  const latest = new Map<string, (typeof analyses)[number]>()
  for (const a of analyses) {
    const cur = latest.get(a.meetingId)
    if (!cur || a.createdAt > cur.createdAt) latest.set(a.meetingId, a)
  }

  const oldEnough = addDays(today, -FOLLOWTHROUGH_MIN_AGE_DAYS)
  const pending: { meetingId: string; content: string; commitmentId: string | null }[] = []
  for (const [meetingId, analysis] of latest) {
    if (localDay(analysis.createdAt) > oldEnough) continue
    let items: AnalysisItem[] = []
    try {
      const parsed = JSON.parse(analysis.actionItemsJson ?? '[]')
      if (Array.isArray(parsed)) items = parsed
    } catch {
      continue
    }
    for (const item of items) {
      if (item.taskId || item.dismissed || item.done) continue
      const content = typeof item.content === 'string' ? item.content.trim() : ''
      if (!content) continue
      pending.push({ meetingId, content, commitmentId: typeof item.commitmentId === 'string' ? item.commitmentId : null })
    }
  }
  if (pending.length === 0) return { meetings: [], commitmentIds: new Set() }

  const linkedIds = [...new Set(pending.map((p) => p.commitmentId).filter((id): id is string => !!id))]
  const statusById = new Map(
    (await inChunks(linkedIds, (chunk) => db.select({ id: commitments.id, status: commitments.status }).from(commitments).where(inArray(commitments.id, chunk)))).map(
      (c) => [c.id, c.status] as const,
    ),
  )
  // An item whose commitment was accepted, done or dismissed has been dealt with.
  const untouched = pending.filter((p) => !p.commitmentId || !statusById.has(p.commitmentId) || statusById.get(p.commitmentId) === 'proposed')
  const commitmentIds = new Set(untouched.map((p) => p.commitmentId).filter((id): id is string => !!id && statusById.get(id) === 'proposed'))
  const out = recent
    .map((m) => ({ ...m, items: untouched.filter((p) => p.meetingId === m.id).map((p) => p.content) }))
    .filter((m) => m.items.length > 0)
    .sort((a, b) => a.date.localeCompare(b.date))
  return { meetings: out, commitmentIds }
}

export function detectMeetingNoFollowthrough(followthrough: Followthrough): HarnessInsightDraft[] {
  const list = followthrough.meetings
  if (list.length === 0) return []
  const itemCount = list.reduce((sum, m) => sum + m.items.length, 0)
  return [{
    kind: 'meeting_no_followthrough',
    title:
      list.length === 1
        ? `${list[0].title} — ${itemCount === 1 ? 'משימה אחת' : `${itemCount} משימות`} מהפגישה בלי המשך`
        : `${list.length} פגישות עם משימות שלא טופלו`,
    body: list.slice(0, 3).map((m) => `${m.title}: ${m.items[0].slice(0, 50)}`).join(' · '),
    severity: 'attention',
    score: Math.min(1, 0.45 + list.length * 0.08),
    personId: null,
    sources: list.slice(0, 3).map((m) => ({ nodeId: nodeId('meeting', m.id), kind: 'meeting', label: m.title })),
    materialKey: list.map((m) => nodeId('meeting', m.id)),
    dedupeKey: 'meeting_no_followthrough',
    ttlDays: 3,
  }]
}

// ─── calendar_overload ─────────────────────────────────────────────────────

function minutesOf(hhmm: string | null): number | null {
  const match = /^(\d{1,2}):(\d{2})/.exec(hhmm ?? '')
  return match ? Number(match[1]) * 60 + Number(match[2]) : null
}

function median(values: number[]): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

/**
 * Today or tomorrow is double-booked, or fuller than this weekday usually is.
 *
 * A clash is two different events that each have someone else in them: a personal block next
 * to a meeting, or the same event stored twice, is not a clash. "Full" is measured against the
 * same weekday over the last eight weeks, so an ordinary eight-meeting day stays quiet.
 */
export async function detectCalendarOverload(ctx: DetectorBase): Promise<HarnessInsightDraft[]> {
  const { db, today } = ctx
  const tomorrow = addDays(today, 1)
  const since = addDays(today, -OVERLOAD_BASELINE_WEEKS * 7)
  const rows = await db
    .select({
      id: meetings.id,
      title: meetings.title,
      date: meetings.date,
      time: meetings.time,
      endTime: meetings.endTime,
      calendarEventId: meetings.calendarEventId,
      calendarParticipants: meetings.calendarParticipants,
    })
    .from(meetings)
    .where(and(gte(meetings.date, since), lte(meetings.date, tomorrow)))
  const countByDay = new Map<string, number>()
  for (const m of rows) countByDay.set(m.date, (countByDay.get(m.date) ?? 0) + 1)

  for (const day of [today, tomorrow]) {
    const dayRows = rows.filter((m) => m.date === day)
    if (dayRows.length === 0) continue
    const linked = await inChunks(dayRows.map((m) => m.id), (chunk) =>
      db
        .select({ meetingId: meetingPeople.meetingId, name: people.name })
        .from(meetingPeople)
        .innerJoin(people, eq(people.id, meetingPeople.personId))
        .where(inArray(meetingPeople.meetingId, chunk)),
    )
    const withOthers = dayRows.flatMap((m) => {
      const names = linked.filter((l) => l.meetingId === m.id).map((l) => l.name)
      if (otherAttendeeCount(names, m.calendarParticipants) < 1) return []
      const start = minutesOf(m.time)
      const end = minutesOf(m.endTime)
      if (start == null || end == null || end <= start) return []
      return [{ ...m, start, end }]
    })
    let clash: [(typeof withOthers)[number], (typeof withOthers)[number]] | null = null
    for (let i = 0; i < withOthers.length && !clash; i++) {
      for (let j = i + 1; j < withOthers.length; j++) {
        const a = withOthers[i]
        const b = withOthers[j]
        if (a.calendarEventId && a.calendarEventId === b.calendarEventId) continue
        if (a.start < b.end && b.start < a.end) {
          clash = [a, b]
          break
        }
      }
    }

    const baseline = Array.from({ length: OVERLOAD_BASELINE_WEEKS }, (_, i) => countByDay.get(addDays(day, -(i + 1) * 7)) ?? 0)
    const secondHighest = [...baseline].sort((a, b) => b - a)[1] ?? 0
    const count = dayRows.length
    const full = count >= OVERLOAD_MIN_MEETINGS && count >= median(baseline) + OVERLOAD_ABOVE_MEDIAN && count >= secondHighest
    if (!clash && !full) continue
    return [{
      kind: 'calendar_overload',
      title: clash ? `חפיפה ביומן ב-${shortDate(day)}` : `יום עמוס מהרגיל ב-${shortDate(day)}`,
      body: clash
        ? `${clash[0].title} ו-${clash[1].title} באותו זמן`
        : `${count} פגישות, מול ${median(baseline)} ביום כזה בדרך כלל`,
      severity: clash ? 'urgent' : 'attention',
      score: clash ? 0.85 : 0.6,
      personId: null,
      sources: [{ nodeId: `day:${day}`, kind: 'calendar_day', label: shortDate(day) }],
      materialKey: (clash ?? dayRows).map((m) => nodeId('meeting', m.id)),
      dedupeKey: `calendar_overload:${day}`,
      ttlDays: Math.max(1, daysBetween(today, day) + 1),
    }]
  }
  return []
}

// ─── project_gone_quiet ────────────────────────────────────────────────────

/**
 * Projects that were moving and stopped. Only projects that matter are candidates: one the
 * owner named as a current priority, or one with real motion in the older band. A project
 * that had a single meeting two months ago did not "go quiet"; it ended.
 */
export async function detectProjectGoneQuiet(ctx: DetectorBase): Promise<HarnessInsightDraft[]> {
  const { db, today } = ctx
  const recentCut = addDays(today, -PROJECT_QUIET_DAYS)
  const oldCut = addDays(today, -PROJECT_LOOKBACK_DAYS)
  const projectRows = await db.select({ id: projects.id, name: projects.name }).from(projects)
  if (projectRows.length === 0) return []

  const meetingRows = await db
    .select({ projectId: meetings.projectId, date: meetings.date })
    .from(meetings)
    .where(and(gte(meetings.date, oldCut), lte(meetings.date, today), not(isNull(meetings.projectId))))
  const taskRows = await db
    .select({ projectId: tasks.projectId, updatedAt: tasks.updatedAt })
    .from(tasks)
    .where(gte(tasks.updatedAt, localDayStartIso(oldCut)))
  const profile = await getOwnerProfile(db)
  const priorityProjects = new Set(
    profile.priorities.filter((p) => p.projectId && (!p.until || p.until >= today)).map((p) => p.projectId as string),
  )

  const quiet: { id: string; name: string }[] = []
  for (const project of projectRows) {
    if (isMuted(ctx.mutes, 'project_gone_quiet', nodeId('project', project.id))) continue
    const dates = [
      ...meetingRows.filter((m) => m.projectId === project.id).map((m) => m.date),
      ...taskRows.filter((t) => t.projectId === project.id).map((t) => localDay(t.updatedAt)),
    ]
    const prior = dates.filter((d) => d >= oldCut && d < recentCut).length
    const hadRecent = dates.some((d) => d >= recentCut)
    if (prior === 0 || hadRecent) continue
    if (!priorityProjects.has(project.id) && prior < PROJECT_MIN_PRIOR_ACTIVITY) continue
    quiet.push(project)
  }
  if (quiet.length === 0) return []
  return [{
    kind: 'project_gone_quiet',
    title: quiet.length === 1 ? `${quiet[0].name} בלי תנועה` : `${quiet.length} פרויקטים בלי תנועה`,
    body: quiet.slice(0, 3).map((p) => p.name).join(' · '),
    severity: 'attention',
    score: 0.5,
    personId: null,
    sources: quiet.slice(0, 3).map((p) => ({ nodeId: nodeId('project', p.id), kind: 'project', label: p.name })),
    materialKey: quiet.map((p) => nodeId('project', p.id)),
    dedupeKey: 'project_gone_quiet',
    ttlDays: 14,
  }]
}

// ─── spend_spike_vs_meetings ───────────────────────────────────────────────

/**
 * This month's spending so far against the same part of the three months before.
 * Comparing a part-month to whole months said "low" on the 5th and "spike" on the 28th.
 * Stays in shadow until transfers between the owner's own accounts are excluded.
 */
export async function detectSpendSpike(ctx: DetectorBase): Promise<HarnessInsightDraft[]> {
  const { db, today } = ctx
  const month = today.slice(0, 7)
  const dayOfMonth = Number(today.slice(8, 10))
  const [year, monthIndex] = month.split('-').map(Number)
  const previous = [1, 2, 3].map((back) => new Date(Date.UTC(year, monthIndex - 1 - back, 1)).toISOString().slice(0, 7))
  const rows = await db
    .select({ amount: financeTransactions.amount, transactionDate: financeTransactions.transactionDate })
    .from(financeTransactions)
    .where(and(eq(financeTransactions.direction, 'out'), gte(financeTransactions.transactionDate, `${previous[2]}-01`)))
  if (rows.length === 0) return []

  /** Spending in a month from its first day through the same day-of-month as today. */
  const spanTotal = (ym: string) =>
    rows
      .filter((r) => r.transactionDate.slice(0, 7) === ym && Number(r.transactionDate.slice(8, 10)) <= dayOfMonth)
      .reduce((sum, r) => sum + (Number(r.amount) || 0), 0)
  const monthTotal = spanTotal(month)
  const history = previous.map(spanTotal).filter((total) => total > 0)
  if (monthTotal <= 0 || history.length === 0) return []
  const baseline = history.reduce((a, b) => a + b, 0) / history.length
  if (monthTotal < baseline * SPEND_SPIKE_RATIO) return []

  const pct = Math.round((monthTotal / baseline - 1) * 100)
  const money = (n: number) => `${Math.round(n).toLocaleString('he-IL')} ₪`
  return [{
    kind: 'spend_spike_vs_meetings',
    title: `ההוצאות החודש גבוהות ב-${pct}% מהרגיל לחלק הזה של החודש`,
    body: `${money(monthTotal)} עד היום, מול ${money(baseline)} בממוצע באותם ימים בחודשים הקודמים`,
    severity: pct > 80 ? 'urgent' : 'attention',
    score: Math.min(1, 0.5 + pct / 200),
    personId: null,
    sources: [{ nodeId: `month:${month}`, kind: 'financial_event', label: `הוצאות ${month}` }],
    dedupeKey: `spend_spike_vs_meetings:${month}`,
    ttlDays: 7,
  }]
}

// ─── promise_task_stalled (N1) ─────────────────────────────────────────────

/**
 * A promise that was accepted and turned into a task, and the task has not been started for
 * three weeks. Creating the task felt like progress; nothing happened since. One card per person.
 */
export async function detectPromiseTaskStalled(ctx: DetectorBase): Promise<HarnessInsightDraft[]> {
  const { db, today } = ctx
  const rows = (
    await db
      .select({
        id: commitments.id,
        personId: commitments.personId,
        senderName: commitments.senderName,
        content: commitments.content,
        owner: commitments.owner,
        dueInferred: commitments.dueInferred,
        taskId: tasks.id,
        taskTitle: tasks.title,
        taskUpdatedAt: tasks.updatedAt,
        taskWorkspaceId: tasks.workspaceId,
      })
      .from(commitments)
      .innerJoin(tasks, eq(tasks.id, commitments.taskId))
      .where(and(eq(commitments.status, 'accepted'), eq(tasks.status, 'not_started')))
      .orderBy(tasks.updatedAt)
  )
    .filter((r) => daysBetween(localDay(r.taskUpdatedAt), today) >= TASK_STALLED_DAYS)
    .filter((r) => !(r.personId && ctx.selfIds.has(r.personId)) && !isSelfPersonName(r.senderName))
  if (rows.length === 0) return []

  const personIds = [...new Set(rows.map((r) => r.personId).filter((id): id is string => !!id))]
  const nameById = new Map(
    (await inChunks(personIds, (chunk) => db.select({ id: people.id, name: people.name }).from(people).where(inArray(people.id, chunk)))).map(
      (p) => [p.id, p.name] as const,
    ),
  )
  const stalledFields = await taskHarnessFields(db, rows.map((r) => r.taskId))
  const worldMap = await loadWorldMap(db)
  const kindOfWorld = new Map(worldMap.worlds.map((w) => [w.id, w.kind]))
  const isWork = (workspaceId: string | null) => {
    const world = worldOf(worldMap, workspaceId)
    return !!world && WORK_WORLD_KINDS.has(kindOfWorld.get(world) ?? '')
  }

  const groups = new Map<string, typeof rows>()
  for (const r of rows) {
    const sender = r.senderName?.trim()
    const key = r.personId ?? (sender ? `sender:${sender}` : 'unassigned')
    groups.set(key, [...(groups.get(key) ?? []), r])
  }
  const out: HarnessInsightDraft[] = []
  for (const [key, list] of groups) {
    const personId = list[0].personId
    if (personId && isMuted(ctx.mutes, 'promise_task_stalled', nodeId('person', personId))) continue
    const who = (personId ? nameById.get(personId) : null) ?? list[0].senderName ?? 'ללא שיוך'
    const stalledDays = daysBetween(localDay(list[0].taskUpdatedAt), today)
    // Urgent only for the owner's own overdue promise at work; the same rule as old commitments.
    const urgent = list.some((r) => r.owner === 'me' && !!r.dueInferred && r.dueInferred.slice(0, 10) < today && isWork(r.taskWorkspaceId))
    const line = (r: (typeof rows)[number]) => {
      // The owner's own progress note is the best answer to "why is this still not started".
      const note = stalledFields.get(r.taskId)?.lastUpdate?.body
      return `${r.owner === 'me' ? 'אתה הבטחת' : 'הובטח לך'}: ${r.content.slice(0, 70)} (${daysBetween(localDay(r.taskUpdatedAt), today)} ימים)${note ? ` · עדכון אחרון: ${note.slice(0, 60)}` : ''}`
    }
    out.push({
      kind: 'promise_task_stalled',
      title:
        list.length === 1
          ? `${who} — הבטחה שהפכה למשימה ולא התחילה ${stalledDays} ימים`
          : `${who} — ${list.length} הבטחות שהפכו למשימה ולא התחילו`,
      body: `${list.slice(0, 2).map(line).join(' · ')}${urgent ? ' · עבר המועד' : ''}`,
      severity: urgent ? 'urgent' : 'attention',
      score: Math.min(1, 0.45 + Math.min(list.length, 5) * 0.05 + Math.min(stalledDays, 100) / 250 + (urgent ? 0.2 : 0)),
      personId,
      sources: [
        ...(personId ? [{ nodeId: nodeId('person', personId), kind: 'person', label: who }] : []),
        ...list.slice(0, 3).map((r) => ({ nodeId: nodeId('task', r.taskId), kind: 'task', label: r.taskTitle.slice(0, 60) })),
      ],
      materialKey: list.map((r) => nodeId('commitment', r.id)),
      dedupeKey: `promise_task_stalled:${key}`,
      ttlDays: 14,
    })
  }
  return out
}

// ─── quote_going_stale (N3) ────────────────────────────────────────────────

/**
 * An issued quote nobody converted, close to its valid-until date or just past it. A quote is
 * not a debt: this never speaks of payment, and it stops reminding a month after the date.
 */
export async function detectQuoteGoingStale(ctx: DetectorBase): Promise<HarnessInsightDraft[]> {
  const { db, today } = ctx
  const quotes = (
    await db
      .select({
        id: salesDocuments.id,
        clientName: salesDocuments.clientName,
        total: salesDocuments.total,
        currency: salesDocuments.currency,
        validUntil: salesDocuments.validUntil,
        personId: salesDocuments.personId,
        companyId: salesDocuments.companyId,
      })
      .from(salesDocuments)
      .where(and(eq(salesDocuments.docType, 'quote'), eq(salesDocuments.status, 'issued'), not(isNull(salesDocuments.validUntil))))
  ).filter((q) => {
    const day = (q.validUntil as string).slice(0, 10)
    return day <= addDays(today, QUOTE_SOON_DAYS) && day >= addDays(today, -QUOTE_PAST_DAYS)
  })
  if (quotes.length === 0) return []

  // Converted = some later document was made from it.
  const converted = new Set(
    (
      await db
        .select({ from: salesDocuments.relatedDocumentId })
        .from(salesDocuments)
        .where(inArray(salesDocuments.relatedDocumentId, quotes.map((q) => q.id)))
    ).map((r) => r.from),
  )
  const open = quotes.filter((q) => !converted.has(q.id))
  if (open.length === 0) return []

  // Is anyone from the client about to be in the room?
  const companyIds = [...new Set(open.map((q) => q.companyId).filter((id): id is string => !!id))]
  const companyPeople = companyIds.length > 0 ? await db.select({ id: people.id, name: people.name, companyId: people.companyId }).from(people).where(inArray(people.companyId, companyIds)) : []
  const directPeople = [...new Set(open.map((q) => q.personId).filter((id): id is string => !!id))]
  const directNames = directPeople.length > 0 ? await db.select({ id: people.id, name: people.name }).from(people).where(inArray(people.id, directPeople)) : []
  const candidateIds = [...new Set([...companyPeople.map((p) => p.id), ...directPeople])]
  const upcoming =
    candidateIds.length > 0
      ? await db
          .select({ personId: meetingPeople.personId, date: meetings.date })
          .from(meetingPeople)
          .innerJoin(meetings, eq(meetings.id, meetingPeople.meetingId))
          .where(and(inArray(meetingPeople.personId, candidateIds), gte(meetings.date, today), lte(meetings.date, addDays(today, QUOTE_MEETING_AHEAD_DAYS))))
          .orderBy(meetings.date)
      : []
  const nameOf = new Map([...companyPeople, ...directNames].map((p) => [p.id, p.name]))
  const meetingFor = (q: (typeof open)[number]) => {
    const ids = new Set([...(q.personId ? [q.personId] : []), ...companyPeople.filter((p) => p.companyId === q.companyId).map((p) => p.id)])
    const hit = upcoming.find((m) => ids.has(m.personId))
    return hit ? { name: nameOf.get(hit.personId) ?? '', date: hit.date } : null
  }

  const money = (q: (typeof open)[number]) => {
    const amount = Math.round(Number(q.total) || 0).toLocaleString('he-IL')
    return q.currency === 'ILS' ? `${amount} ₪` : `${amount} ${q.currency}`
  }
  const lines = open.map((q) => {
    const days = daysBetween(today, (q.validUntil as string).slice(0, 10))
    const when = days > 0 ? `פג בעוד ${days} ימים` : days === 0 ? 'פג היום' : `פג לפני ${-days} ימים`
    const meeting = meetingFor(q)
    return { q, days, meeting, text: `${q.clientName || q.id}: ${money(q)} · ${when}${meeting ? ` · פגישה עם ${meeting.name} ב-${shortDate(meeting.date)}` : ''}` }
  })
  const attention = lines.some((l) => l.meeting || (l.days >= 0 && l.days <= 3))
  return [{
    kind: 'quote_going_stale',
    title: open.length === 1 ? 'הצעת מחיר אחת עומדת לפוג בלי המשך' : `${open.length} הצעות מחיר עומדות לפוג בלי המשך`,
    body: lines.slice(0, 4).map((l) => l.text).join(' · '),
    severity: attention ? 'attention' : 'info',
    score: attention ? 0.6 : 0.35,
    personId: null,
    sources: open.slice(0, 4).map((q) => ({ nodeId: `quote:${q.id}`, kind: 'quote', label: q.clientName || q.id })),
    materialKey: open.map((q) => `quote:${q.id}`),
    dedupeKey: 'quote_going_stale',
    ttlDays: 7,
  }]
}

// ─── chased_on_two_channels (N2) ───────────────────────────────────────────

const CHANNEL_LABEL = { email: 'מייל', whatsapp: 'וואטסאפ', slack: 'Slack' } as const

/**
 * The same person is waiting for an answer on two channels at once: they wrote, got nothing,
 * and wrote again somewhere else. Their conversations are already counted in the reply backlog;
 * this card says whom to answer first. A channel whose source is stale is not counted.
 */
export async function detectChasedOnTwoChannels(ctx: DetectorBase, loaded: WaitingConversations): Promise<HarnessInsightDraft[]> {
  const { db, today } = ctx
  const blind = new Set<string>([
    ...(ctx.sources.gmail === 'stale' && ctx.sources.outlook_mail !== 'ok' ? ['email'] : []),
    ...(ctx.sources.whatsapp === 'stale' ? ['whatsapp'] : []),
    ...(ctx.sources.slack === 'stale' ? ['slack'] : []),
  ])
  const byPerson = new Map<string, WaitingConversations['waiting']>()
  for (const w of loaded.waiting) {
    if (!w.personId || blind.has(w.channel) || ctx.selfIds.has(w.personId)) continue
    byPerson.set(w.personId, [...(byPerson.get(w.personId) ?? []), w])
  }
  const chased = [...byPerson.entries()].filter(([, list]) => new Set(list.map((w) => w.channel)).size >= 2)
  if (chased.length === 0) return []

  const ids = chased.map(([id]) => id).filter((id) => !isMuted(ctx.mutes, 'chased_on_two_channels', nodeId('person', id)))
  if (ids.length === 0) return []
  const nameById = new Map(
    (await inChunks(ids, (chunk) => db.select({ id: people.id, name: people.name }).from(people).where(and(inArray(people.id, chunk), eq(people.status, 'confirmed'))))).map(
      (p) => [p.id, p.name] as const,
    ),
  )
  const meetingSoon = new Set(
    (
      await inChunks(ids, (chunk) =>
        db
          .select({ personId: meetingPeople.personId })
          .from(meetingPeople)
          .innerJoin(meetings, eq(meetings.id, meetingPeople.meetingId))
          .where(and(inArray(meetingPeople.personId, chunk), gte(meetings.date, today), lte(meetings.date, ctx.horizon))),
      )
    ).map((r) => r.personId),
  )

  const out: HarnessInsightDraft[] = []
  for (const [personId, all] of chased) {
    const name = nameById.get(personId)
    if (!name) continue
    const list = [...all].sort((a, b) => a.at - b.at)
    const firstDays = daysBetween(localDay(list[0].at), today)
    const channels = [...new Set(list.map((w) => w.channel))]
    const urgent = firstDays > CHASE_URGENT_DAYS && meetingSoon.has(personId)
    out.push({
      kind: 'chased_on_two_channels',
      title: `${name} מחכה לך ב${channels.length === 2 ? 'שני' : String(channels.length)} ערוצים`,
      // Channel, how long, and a mail subject. Never the text of a message.
      body: list
        .slice(0, 4)
        .map((w) => `${CHANNEL_LABEL[w.channel]}: ${daysBetween(localDay(w.at), today)} ימים${w.subject ? ` · "${w.subject.slice(0, 40)}"` : ''}`)
        .join(' · '),
      severity: urgent ? 'urgent' : 'attention',
      score: Math.min(1, 0.6 + channels.length * 0.05 + Math.min(firstDays, 20) / 100 + (urgent ? 0.15 : 0)),
      personId,
      sources: [
        { nodeId: nodeId('person', personId), kind: 'person', label: name },
        ...list.slice(0, 3).map((w) => ({ nodeId: w.id, kind: 'conversation', label: CHANNEL_LABEL[w.channel] })),
      ],
      materialKey: list.map((w) => w.id),
      dedupeKey: `chased_on_two_channels:${personId}`,
      ttlDays: 5,
    })
  }
  return out
}
