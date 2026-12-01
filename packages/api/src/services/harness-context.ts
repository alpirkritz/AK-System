/**
 * Harness Context Indexer — folds every domain into one world model.
 *
 * Each cron owns one domain and throws its snapshot away once the message is sent.
 * This walks the same source tables and writes `harness_nodes` / `harness_edges`, so
 * the reasoner can ask questions that cross domains ("silent in WhatsApp *and* owes me
 * something *and* sits on tomorrow's calendar") without re-querying six services.
 *
 * Node and edge ids are deterministic, so a re-index updates in place.
 */
import { and, desc, eq, gte, inArray, lte, notInArray, or, sql } from 'drizzle-orm'
import {
  commitments,
  financeTransactions,
  meetingAnalyses,
  memoryLinks,
  projectPeople,
  projects,
  tasks,
  harnessEdges,
  harnessNodes,
  meetingPeople,
  meetings,
  people,
  personEmailThreads,
  personExternalIds,
  slackMembers,
  slackMessages,
  slackChannels,
  voiceRecordings,
  whatsappDmMessages,
  whatsappGroups,
  whatsappMessages,
  type getDb,
} from '@ak-system/database'
import { BEHAVIORAL_MIN_TRANSCRIPT_CHARS, BEHAVIORAL_WINDOW_DAYS } from '@ak-system/types'
import { gmailThreadUrl } from './commitments'
import { topicTokens } from '../lib/topic-match'
import { writeHarnessStamp } from './harness-stamps'
import { localDay } from '../lib/local-day'
import { loadWorldMap, worldOf } from './world-scope'
import { mirrorToGrag } from './harness-grag'
import { listAffiliations, type PersonAffiliation } from './person-workspaces'

type Db = ReturnType<typeof getDb>

function safeJsonArray(raw: string | null): unknown[] {
  if (!raw) return []
  try {
    const v = JSON.parse(raw)
    return Array.isArray(v) ? v : []
  } catch {
    return []
  }
}

export type HarnessScope =
  | 'people'
  | 'meetings'
  | 'commitments'
  | 'whatsapp'
  | 'slack'
  | 'finance'
  | 'voice'
  | 'analyses'
  | 'email'
  | 'projects'
  | 'topics'

export const HARNESS_SCOPES: HarnessScope[] = [
  'people',
  'meetings',
  'commitments',
  'whatsapp',
  'slack',
  'finance',
  'voice',
  'analyses',
  'email',
  'projects',
  'topics',
]

export interface IndexOptions {
  scopes?: HarnessScope[]
  /** How far back to walk the time-series domains. Keeps a run bounded. */
  windowDays?: number
  now?: Date
}

export interface IndexResult {
  nodes: number
  edges: number
  byScope: Record<string, number>
  windowStart: string
  durationMs: number
}

interface NodeDraft {
  id: string
  kind: string
  entityId: string
  label: string
  summary: string | null
  attrs: Record<string, unknown> | null
  occurredAt: string | null
}

interface EdgeDraft {
  fromId: string
  toId: string
  kind: string
  weight?: number
  occurredAt?: string | null
  attrs?: Record<string, unknown> | null
}

const DEFAULT_WINDOW_DAYS = 30
/** Per-domain row cap. The reasoner reads summaries, not raw history. */
const SCOPE_LIMIT = 500
/** A transaction this close to a meeting is treated as plausibly caused by it. */

export function nodeId(kind: string, entityId: string): string {
  return `${kind}:${entityId}`
}

function edgeId(kind: string, fromId: string, toId: string): string {
  return `${kind}:${fromId}:${toId}`
}

function isoDaysAgo(now: Date, days: number): string {
  return new Date(now.getTime() - days * 86400000).toISOString()
}

/**
 * Date columns are not uniform across domains: `meetings.date` is `YYYY-MM-DD`, while
 * bank rows arrive from the scrapers as full ISO timestamps. Everything here reduces to
 * a calendar day first, so no code path concatenates a time onto a value that already
 * carries one and ends up with an invalid date.
 */
function dayKey(value: string | null | undefined): string | null {
  if (!value) return null
  const day = value.slice(0, 10)
  return /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : null
}

/** Midday UTC of the value's calendar day, or null when it is not a usable date. */
function middayMs(value: string | null | undefined): number | null {
  const day = dayKey(value)
  if (!day) return null
  const ms = new Date(`${day}T12:00:00.000Z`).getTime()
  return Number.isFinite(ms) ? ms : null
}

const WORKSPACE_KIND_LABELS: Record<string, string> = {
  employer: 'מעסיק',
  own_company: 'חברה שלי',
  personal: 'אישי',
  other: 'אחר',
}

/** `"Dragontail · מעסיק · colleague · מדווח ל: מיכל | פרטי · אישי · friend"` — the line the reasoner reads. */
export function describeAffiliations(affiliations: PersonAffiliation[]): string | null {
  if (affiliations.length === 0) return null
  return affiliations
    .map((a) =>
      [
        a.workspaceName,
        a.workspaceKind ? WORKSPACE_KIND_LABELS[a.workspaceKind] ?? a.workspaceKind : null,
        a.relationshipType,
        a.reportsToName ? `מדווח ל: ${a.reportsToName}` : null,
      ]
        .filter(Boolean)
        .join(' · '),
    )
    .join(' | ')
}

function truncate(text: string | null | undefined, max = 180): string | null {
  if (!text) return null
  const flat = text.replace(/\s+/g, ' ').trim()
  if (!flat) return null
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}

/**
 * Splits drafts into inserts and updates by reading the existing ids first.
 * Drizzle's upsert syntax differs between the pg and sqlite drivers, and `getDb()`
 * returns either — a read-then-write keeps one code path for both.
 */
async function writeNodes(db: Db, drafts: NodeDraft[], now: string): Promise<number> {
  if (drafts.length === 0) return 0
  const unique = new Map(drafts.map((d) => [d.id, d]))
  const ids = [...unique.keys()]
  const existing = new Set<string>()
  for (let i = 0; i < ids.length; i += 200) {
    const chunk = ids.slice(i, i + 200)
    const rows = await db.select({ id: harnessNodes.id }).from(harnessNodes).where(inArray(harnessNodes.id, chunk))
    for (const r of rows) existing.add(r.id)
  }

  const inserts = []
  for (const draft of unique.values()) {
    const row = {
      id: draft.id,
      kind: draft.kind,
      entityId: draft.entityId,
      label: draft.label,
      summary: draft.summary,
      attrs: draft.attrs ? JSON.stringify(draft.attrs) : null,
      occurredAt: draft.occurredAt,
    }
    if (existing.has(draft.id)) {
      await db
        .update(harnessNodes)
        .set({ ...row, updatedAt: now })
        .where(eq(harnessNodes.id, draft.id))
    } else {
      inserts.push({ ...row, createdAt: now, updatedAt: now })
    }
  }
  for (let i = 0; i < inserts.length; i += 100) {
    await db.insert(harnessNodes).values(inserts.slice(i, i + 100))
  }
  return unique.size
}

async function writeEdges(db: Db, drafts: EdgeDraft[], now: string): Promise<number> {
  if (drafts.length === 0) return 0
  const unique = new Map<string, EdgeDraft & { id: string }>()
  for (const d of drafts) {
    const id = edgeId(d.kind, d.fromId, d.toId)
    unique.set(id, { ...d, id })
  }
  const ids = [...unique.keys()]
  const existing = new Set<string>()
  for (let i = 0; i < ids.length; i += 200) {
    const chunk = ids.slice(i, i + 200)
    const rows = await db.select({ id: harnessEdges.id }).from(harnessEdges).where(inArray(harnessEdges.id, chunk))
    for (const r of rows) existing.add(r.id)
  }

  const inserts = []
  for (const draft of unique.values()) {
    const row = {
      id: draft.id,
      fromId: draft.fromId,
      toId: draft.toId,
      kind: draft.kind,
      // `weight` is NOT NULL, and SQLite stores a NaN as NULL — never pass one through.
      weight: Number.isFinite(draft.weight) ? (draft.weight as number) : 1,
      occurredAt: draft.occurredAt ?? null,
      attrs: draft.attrs ? JSON.stringify(draft.attrs) : null,
    }
    if (existing.has(draft.id)) {
      await db.update(harnessEdges).set(row).where(eq(harnessEdges.id, draft.id))
    } else {
      inserts.push({ ...row, createdAt: now })
    }
  }
  for (let i = 0; i < inserts.length; i += 100) {
    await db.insert(harnessEdges).values(inserts.slice(i, i + 100))
  }
  return unique.size
}

/** Walks every requested domain and reconciles the world model against it. */
export async function indexHarnessWorld(db: Db, options: IndexOptions = {}): Promise<IndexResult> {
  const startedAt = Date.now()
  const now = options.now ?? new Date()
  const nowIso = now.toISOString()
  const windowDays = options.windowDays ?? DEFAULT_WINDOW_DAYS
  const windowStartIso = isoDaysAgo(now, windowDays)
  const windowStartDate = localDay(windowStartIso)
  const windowStartMs = new Date(windowStartIso).getTime()
  const scopes = new Set(options.scopes ?? HARNESS_SCOPES)

  const nodes: NodeDraft[] = []
  const edges: EdgeDraft[] = []
  const byScope: Record<string, number> = {}

  /** Meetings are needed as edge targets even when only another scope was requested. */
  const needMeetings =
    scopes.has('meetings') || scopes.has('finance') || scopes.has('voice') || scopes.has('projects') || scopes.has('topics')
  const meetingRows = needMeetings
    ? await db
        .select({
          id: meetings.id,
          title: meetings.title,
          date: meetings.date,
          time: meetings.time,
          category: meetings.category,
          location: meetings.location,
          seriesId: meetings.seriesId,
          projectId: meetings.projectId,
          workspaceId: meetings.workspaceId,
        })
        .from(meetings)
        .where(gte(meetings.date, windowStartDate))
        .orderBy(desc(meetings.date))
        .limit(SCOPE_LIMIT)
    : []

  if (scopes.has('people')) {
    const rows = await db
      .select({
        id: people.id,
        name: people.name,
        role: people.role,
        company: people.company,
        email: people.email,
        phone: people.phone,
        lastContact: people.lastContact,
        status: people.status,
      })
      .from(people)
      .where(eq(people.status, 'confirmed'))
      .limit(SCOPE_LIMIT)

    const affiliationsByPerson = await listAffiliations(db, rows.map((p) => p.id))

    for (const p of rows) {
      const descriptor = [p.role, p.company].filter(Boolean).join(' · ')
      const affiliations = affiliationsByPerson.get(p.id) ?? []
      const domainLine = describeAffiliations(affiliations)
      nodes.push({
        id: nodeId('person', p.id),
        kind: 'person',
        entityId: p.id,
        label: p.name,
        summary: [domainLine, descriptor].filter(Boolean).join(' — ') || null,
        attrs: {
          email: p.email,
          phone: p.phone,
          lastContact: p.lastContact,
          workspaces: affiliations.map((a) => ({
            name: a.workspaceName,
            kind: a.workspaceKind,
            relationshipType: a.relationshipType,
            reportsToName: a.reportsToName,
          })),
        },
        occurredAt: null,
      })
    }
    byScope.people = rows.length
  }

  if (scopes.has('meetings')) {
    for (const m of meetingRows) {
      const day = dayKey(m.date)
      nodes.push({
        id: nodeId('meeting', m.id),
        kind: 'meeting',
        entityId: m.id,
        label: m.title,
        summary: [m.date, m.time, m.location].filter(Boolean).join(' · '),
        attrs: { date: m.date, time: m.time, category: m.category, seriesId: m.seriesId, projectId: m.projectId },
        occurredAt: day ? `${day}T${(m.time || '00:00').padStart(5, '0')}:00` : null,
      })
    }

    const meetingIds = meetingRows.map((m) => m.id)
    for (let i = 0; i < meetingIds.length; i += 200) {
      const chunk = meetingIds.slice(i, i + 200)
      if (chunk.length === 0) break
      const links = await db
        .select({ meetingId: meetingPeople.meetingId, personId: meetingPeople.personId })
        .from(meetingPeople)
        .where(inArray(meetingPeople.meetingId, chunk))
      const dateById = new Map(meetingRows.map((m) => [m.id, m.date]))
      for (const link of links) {
        edges.push({
          fromId: nodeId('person', link.personId),
          toId: nodeId('meeting', link.meetingId),
          kind: 'ATTENDED',
          occurredAt: dateById.get(link.meetingId) ?? null,
        })
      }
    }
    byScope.meetings = meetingRows.length
  }

  if (scopes.has('commitments')) {
    const rows = await db
      .select()
      .from(commitments)
      .where(inArray(commitments.status, ['proposed', 'accepted']))
      .orderBy(desc(commitments.createdAt))
      .limit(SCOPE_LIMIT)

    for (const c of rows) {
      nodes.push({
        id: nodeId('commitment', c.id),
        kind: 'commitment',
        entityId: c.id,
        label: truncate(c.content, 90) ?? 'התחייבות',
        summary: truncate(c.sourceReason ?? c.sourceSnippet, 160),
        attrs: {
          owner: c.owner,
          status: c.status,
          source: c.source,
          dueInferred: c.dueInferred,
          personId: c.personId,
          senderName: c.senderName,
        },
        occurredAt: c.sourceTs ? new Date(c.sourceTs).toISOString() : c.createdAt,
      })
      if (c.personId) {
        edges.push({
          fromId: nodeId('person', c.personId),
          toId: nodeId('commitment', c.id),
          kind: 'HAS_COMMITMENT',
          occurredAt: c.createdAt,
          attrs: { owner: c.owner, status: c.status },
        })
      }
    }
    byScope.commitments = rows.length
  }

  if (scopes.has('whatsapp')) {
    const groupRows = await db
      .select({
        id: whatsappMessages.id,
        sender: whatsappMessages.sender,
        senderName: whatsappMessages.senderName,
        text: whatsappMessages.text,
        ts: whatsappMessages.ts,
        groupJid: whatsappMessages.groupJid,
        groupName: whatsappGroups.name,
      })
      .from(whatsappMessages)
      .leftJoin(whatsappGroups, eq(whatsappGroups.jid, whatsappMessages.groupJid))
      .where(gte(whatsappMessages.ts, windowStartMs))
      .orderBy(desc(whatsappMessages.ts))
      .limit(SCOPE_LIMIT)

    for (const m of groupRows) {
      nodes.push({
        id: nodeId('whatsapp_signal', m.id),
        kind: 'whatsapp_signal',
        entityId: m.id,
        label: m.groupName ? `${m.groupName} · ${m.senderName}` : m.senderName,
        summary: truncate(m.text, 160),
        attrs: { channel: 'group', groupJid: m.groupJid, groupName: m.groupName, sender: m.sender },
        occurredAt: new Date(m.ts).toISOString(),
      })
    }

    const dmRows = await db
      .select({
        id: whatsappDmMessages.id,
        personId: whatsappDmMessages.personId,
        fromMe: whatsappDmMessages.fromMe,
        text: whatsappDmMessages.text,
        ts: whatsappDmMessages.ts,
        jid: whatsappDmMessages.whatsappJid,
      })
      .from(whatsappDmMessages)
      .where(gte(whatsappDmMessages.ts, windowStartMs))
      .orderBy(desc(whatsappDmMessages.ts))
      .limit(SCOPE_LIMIT)

    for (const m of dmRows) {
      nodes.push({
        id: nodeId('whatsapp_signal', m.id),
        kind: 'whatsapp_signal',
        entityId: m.id,
        label: m.fromMe ? 'אני · הודעה אישית' : 'הודעה אישית',
        summary: truncate(m.text, 160),
        attrs: { channel: 'dm', jid: m.jid, fromMe: !!m.fromMe, personId: m.personId },
        occurredAt: new Date(m.ts).toISOString(),
      })
      if (m.personId) {
        edges.push({
          fromId: nodeId('person', m.personId),
          toId: nodeId('whatsapp_signal', m.id),
          kind: 'MENTIONED_IN',
          occurredAt: new Date(m.ts).toISOString(),
          attrs: { channel: 'dm', fromMe: !!m.fromMe },
        })
      }
    }
    byScope.whatsapp = groupRows.length + dmRows.length
  }

  if (scopes.has('slack')) {
    const channelRows = await db
      .select({
        id: slackMessages.id,
        channelId: slackMessages.channelId,
        userId: slackMessages.userId,
        userName: slackMessages.userName,
        text: slackMessages.text,
        ts: slackMessages.ts,
        channelName: slackChannels.name,
        channelKind: slackChannels.kind,
        memberIds: slackChannels.memberIds,
      })
      .from(slackMessages)
      .leftJoin(slackChannels, eq(slackChannels.channelId, slackMessages.channelId))
      .where(and(gte(slackMessages.ts, windowStartMs), sql`${slackMessages.deleted} = 0`))
      .orderBy(desc(slackMessages.ts))
      .limit(SCOPE_LIMIT)

    // Slack users linked to People, and the owner's own ids — so a message attaches to a person
    // the way WhatsApp does (slack-ec2-sync-whatsapp-parity §D).
    const slackLinks = (await db
      .select({ externalId: personExternalIds.externalId, personId: personExternalIds.personId })
      .from(personExternalIds)
      .where(eq(personExternalIds.provider, 'slack'))) as { externalId: string; personId: string }[]
    const personBySlackUser = new Map<string, string>(slackLinks.map((r) => [r.externalId, r.personId]))
    const selfRows = (await db.select({ userId: slackMembers.userId }).from(slackMembers).where(sql`${slackMembers.isSelf} = 1`)) as { userId: string }[]
    const slackSelf = new Set<string>(selfRows.map((r) => r.userId))

    for (const m of channelRows) {
      const kind = m.channelKind === 'dm' || m.channelKind === 'group_dm' ? m.channelKind : 'channel'
      const fromMe = slackSelf.has(m.userId)
      nodes.push({
        id: nodeId('slack_signal', m.id),
        kind: 'slack_signal',
        entityId: m.id,
        label: kind === 'channel' && m.channelName ? `#${m.channelName} · ${m.userName}` : m.channelName ? `${m.channelName} · ${m.userName}` : m.userName,
        summary: truncate(m.text, 160),
        attrs: { channel: kind, channelId: m.channelId, channelName: m.channelName, userId: m.userId, fromMe },
        occurredAt: new Date(m.ts).toISOString(),
      })
      // The author, and for a DM the counterpart too (my own message in a DM is about them).
      const linked = new Set<string>()
      const author = personBySlackUser.get(m.userId)
      if (author && !fromMe) linked.add(author)
      if (kind === 'dm') {
        let ids: string[] = []
        try {
          ids = JSON.parse(m.memberIds ?? '[]') as string[]
        } catch {
          ids = []
        }
        for (const id of ids) {
          const p = personBySlackUser.get(String(id))
          if (p && !slackSelf.has(String(id))) linked.add(p)
        }
      }
      for (const personId of linked) {
        edges.push({
          fromId: nodeId('person', personId),
          toId: nodeId('slack_signal', m.id),
          kind: 'MENTIONED_IN',
          occurredAt: new Date(m.ts).toISOString(),
          attrs: { channel: kind, fromMe },
        })
      }
    }
    byScope.slack = channelRows.length
  }

  if (scopes.has('email')) {
    const rows = await db
      .select({
        id: personEmailThreads.id,
        personId: personEmailThreads.personId,
        gmailThreadId: personEmailThreads.gmailThreadId,
        accountEmail: personEmailThreads.accountEmail,
        subject: personEmailThreads.subject,
        snippet: personEmailThreads.snippet,
        date: personEmailThreads.date,
        messageCount: personEmailThreads.messageCount,
      })
      .from(personEmailThreads)
      .where(gte(personEmailThreads.date, windowStartIso))
      .orderBy(desc(personEmailThreads.date))
      .limit(SCOPE_LIMIT)

    for (const t of rows) {
      nodes.push({
        id: nodeId('email_thread', t.id),
        kind: 'email_thread',
        entityId: t.id,
        label: truncate(t.subject, 90) ?? '(ללא נושא)',
        summary: truncate(t.snippet, 160),
        attrs: {
          // Subject and snippet only — the sync never fetches bodies, and neither does this.
          gmailUrl: gmailThreadUrl(t.gmailThreadId),
          accountEmail: t.accountEmail,
          messageCount: t.messageCount ?? 1,
          personId: t.personId,
        },
        occurredAt: t.date,
      })
      edges.push({
        fromId: nodeId('person', t.personId),
        toId: nodeId('email_thread', t.id),
        kind: 'MENTIONED_IN',
        occurredAt: t.date,
        attrs: { channel: 'email', messageCount: t.messageCount ?? 1 },
      })
    }

    // Provenance, not a guess: `email-sync` stores the thread key as the commitment's
    // `sourceId`, so an email-sourced commitment joins back to its thread exactly.
    if (rows.length > 0) {
      const threadIdByKey = new Map(rows.map((t) => [t.gmailThreadId, t.id] as const))
      const sourced = await db
        .select({ id: commitments.id, sourceId: commitments.sourceId })
        .from(commitments)
        .where(and(eq(commitments.source, 'email'), inArray(commitments.sourceId, [...threadIdByKey.keys()])))
      for (const c of sourced) {
        const threadId = c.sourceId ? threadIdByKey.get(c.sourceId) : undefined
        if (!threadId) continue
        edges.push({
          fromId: nodeId('email_thread', threadId),
          toId: nodeId('commitment', c.id),
          kind: 'RELATED_TO',
          attrs: { via: 'email_source' },
        })
      }
    }
    byScope.email = rows.length
  }

  if (scopes.has('finance')) {
    const rows = await db
      .select({
        id: financeTransactions.id,
        amount: financeTransactions.amount,
        currency: financeTransactions.currency,
        direction: financeTransactions.direction,
        category: financeTransactions.category,
        description: financeTransactions.description,
        transactionDate: financeTransactions.transactionDate,
      })
      .from(financeTransactions)
      .where(gte(financeTransactions.transactionDate, windowStartDate))
      .orderBy(desc(financeTransactions.transactionDate))
      .limit(SCOPE_LIMIT)

    for (const t of rows) {
      const day = dayKey(t.transactionDate)
      nodes.push({
        id: nodeId('financial_event', t.id),
        kind: 'financial_event',
        entityId: t.id,
        label: truncate(t.description, 80) ?? t.category ?? 'תנועה',
        summary: `${t.direction === 'out' ? '-' : '+'}${t.amount} ${t.currency} · ${day ?? t.transactionDate}`,
        attrs: {
          amount: Number(t.amount) || 0,
          currency: t.currency,
          direction: t.direction,
          category: t.category,
          date: day,
        },
        occurredAt: day ? `${day}T12:00:00.000Z` : null,
      })
    }

    byScope.finance = rows.length
  }

  if (scopes.has('voice')) {
    const rows = await db
      .select({
        id: voiceRecordings.id,
        meetingId: voiceRecordings.meetingId,
        duration: voiceRecordings.duration,
        status: voiceRecordings.status,
        transcriptText: voiceRecordings.transcriptText,
        createdAt: voiceRecordings.createdAt,
      })
      .from(voiceRecordings)
      .where(gte(voiceRecordings.createdAt, windowStartIso))
      .orderBy(desc(voiceRecordings.createdAt))
      .limit(SCOPE_LIMIT)

    for (const v of rows) {
      nodes.push({
        id: nodeId('voice_recording', v.id),
        kind: 'voice_recording',
        entityId: v.id,
        label: `הקלטה · ${Math.round((v.duration || 0) / 60)} דק׳`,
        summary: truncate(v.transcriptText, 200),
        attrs: { status: v.status, meetingId: v.meetingId, duration: v.duration },
        occurredAt: v.createdAt,
      })
      if (v.meetingId) {
        edges.push({
          fromId: nodeId('meeting', v.meetingId),
          toId: nodeId('voice_recording', v.id),
          kind: 'RELATED_TO',
          occurredAt: v.createdAt,
        })
      }
    }
    byScope.voice = rows.length
  }


  if (scopes.has('analyses')) {
    // Only the behavioral window is walked: conversations older than BEHAVIORAL_WINDOW_DAYS are never read.
    const analysisStart = new Date(now.getTime() - BEHAVIORAL_WINDOW_DAYS * 86400000).toISOString()
    const rows = await db
      .select({
        id: meetingAnalyses.id,
        meetingId: meetingAnalyses.meetingId,
        topic: meetingAnalyses.topic,
        keyInsight: meetingAnalyses.keyInsight,
        mood: meetingAnalyses.mood,
        score: meetingAnalyses.score,
        improveTags: meetingAnalyses.improveTags,
        personTags: meetingAnalyses.personTags,
        workspaceIds: meetingAnalyses.workspaceIds,
        transcriptLen: sql<number>`length(coalesce(${meetingAnalyses.transcriptText}, ''))`,
        createdAt: meetingAnalyses.createdAt,
      })
      .from(meetingAnalyses)
      .where(and(eq(meetingAnalyses.status, 'completed'), gte(meetingAnalyses.createdAt, analysisStart)))
      .orderBy(desc(meetingAnalyses.createdAt))
      .limit(SCOPE_LIMIT)
    const usable = rows.filter((r) => r.transcriptLen >= BEHAVIORAL_MIN_TRANSCRIPT_CHARS)
    const attendees = usable.length
      ? await db
          .select({ meetingId: meetingPeople.meetingId, personId: meetingPeople.personId })
          .from(meetingPeople)
          .where(inArray(meetingPeople.meetingId, usable.map((r) => r.meetingId)))
      : []
    const byMeeting = new Map<string, string[]>()
    for (const a of attendees) byMeeting.set(a.meetingId, [...(byMeeting.get(a.meetingId) ?? []), a.personId])
    for (const a of usable) {
      nodes.push({
        id: nodeId('analysis', a.id),
        kind: 'analysis',
        entityId: a.id,
        label: truncate(a.topic, 80) ?? 'ניתוח שיחה',
        summary: truncate(a.keyInsight, 200),
        attrs: {
          score: a.score,
          mood: a.mood,
          improveTags: safeJsonArray(a.improveTags),
          personTags: safeJsonArray(a.personTags),
          workspaceIds: safeJsonArray(a.workspaceIds),
        },
        occurredAt: a.createdAt,
      })
      edges.push({ fromId: nodeId('analysis', a.id), toId: nodeId('meeting', a.meetingId), kind: 'ANALYZES', occurredAt: a.createdAt })
      for (const personId of byMeeting.get(a.meetingId) ?? []) {
        edges.push({ fromId: nodeId('analysis', a.id), toId: nodeId('person', personId), kind: 'ABOUT', occurredAt: a.createdAt })
      }
    }
    byScope.analyses = usable.length
  }

  const projectRows =
    scopes.has('projects') || scopes.has('topics')
      ? await db.select({ id: projects.id, name: projects.name, brief: projects.standingBrief, workspaceId: projects.workspaceId }).from(projects)
      : []

  if (scopes.has('projects')) {
    const openTasks = await db
      .select({ projectId: tasks.projectId })
      .from(tasks)
      .where(eq(tasks.done, false))
    const openByProject = new Map<string, number>()
    for (const t of openTasks) if (t.projectId) openByProject.set(t.projectId, (openByProject.get(t.projectId) ?? 0) + 1)
    const lastMeeting = new Map<string, string>()
    for (const m of meetingRows) {
      if (m.projectId && (!lastMeeting.has(m.projectId) || m.date > (lastMeeting.get(m.projectId) as string))) {
        lastMeeting.set(m.projectId, m.date)
      }
    }
    const worldMap = await loadWorldMap(db)
    for (const pr of projectRows) {
      nodes.push({
        id: nodeId('project', pr.id),
        kind: 'project',
        entityId: pr.id,
        label: pr.name,
        summary: truncate(pr.brief, 180) ?? pr.name,
        attrs: { workspaceId: pr.workspaceId, worldId: worldOf(worldMap, pr.workspaceId), openTasks: openByProject.get(pr.id) ?? 0, lastMeetingAt: lastMeeting.get(pr.id) ?? null },
        occurredAt: lastMeeting.get(pr.id) ? `${lastMeeting.get(pr.id)}T00:00:00` : null,
      })
    }
    const projectWorld = new Map(projectRows.map((pr) => [pr.id, worldOf(worldMap, pr.workspaceId)]))
    for (const m of meetingRows) {
      if (!m.projectId) continue
      const mw = worldOf(worldMap, m.workspaceId)
      const pw = projectWorld.get(m.projectId) ?? null
      if (mw && pw && mw !== pw) continue // a cross-world link is a conflict, not a relationship
      edges.push({ fromId: nodeId('meeting', m.id), toId: nodeId('project', m.projectId), kind: 'BELONGS_TO', occurredAt: m.date })
    }
    const members = await db.select({ projectId: projectPeople.projectId, personId: projectPeople.personId }).from(projectPeople)
    for (const link of members) {
      edges.push({ fromId: nodeId('person', link.personId), toId: nodeId('project', link.projectId), kind: 'MEMBER_OF' })
    }
    byScope.projects = projectRows.length
  }

  if (scopes.has('topics')) {
    const topics = await collectTopics(db, meetingRows, projectRows.map((p) => p.name), windowStartDate)
    for (const t of topics) {
      nodes.push({
        id: nodeId('topic', t.token),
        kind: 'topic',
        entityId: t.token,
        label: t.token,
        summary: `${t.sourceCount} מקורות`,
        attrs: { meetings: t.meetingIds.length, tasks: t.taskIds.length, groups: t.groupNames },
        occurredAt: null,
      })
      for (const meetingId of t.meetingIds) {
        edges.push({ fromId: nodeId('meeting', meetingId), toId: nodeId('topic', t.token), kind: 'ABOUT' })
      }
    }
    byScope.topics = topics.length
  }

  const nodeCount = await writeNodes(db, nodes, nowIso)
  const edgeCount = await writeEdges(db, edges, nowIso)
  await writeHarnessStamp(db, 'harnessIndexedAt', nowIso)

  await mirrorToGrag(
    nodes
      .filter((n) => n.summary)
      .slice(0, 50)
      .map((n) => `[${n.kind}] ${n.label}: ${n.summary}`),
  )

  return {
    nodes: nodeCount,
    edges: edgeCount,
    byScope,
    windowStart: windowStartIso,
    durationMs: Date.now() - startedAt,
  }
}

export interface WorldStateSummary {
  nodesByKind: Record<string, number>
  edgesByKind: Record<string, number>
  lastIndexedAt: string | null
}

/** Counts per kind plus the freshness stamp — the cheap half of `harness.worldState`. */
export async function worldStateSummary(db: Db): Promise<WorldStateSummary> {
  // Counted in the database: the graph holds thousands of rows and this runs on every dashboard load.
  const nodeRows = await db
    .select({ kind: harnessNodes.kind, n: sql<number>`count(*)`, last: sql<string | null>`max(${harnessNodes.updatedAt})` })
    .from(harnessNodes)
    .groupBy(harnessNodes.kind)
  const edgeRows = await db.select({ kind: harnessEdges.kind, n: sql<number>`count(*)` }).from(harnessEdges).groupBy(harnessEdges.kind)

  const nodesByKind: Record<string, number> = {}
  let lastIndexedAt: string | null = null
  for (const r of nodeRows) {
    nodesByKind[r.kind] = Number(r.n)
    if (r.last && (!lastIndexedAt || r.last > lastIndexedAt)) lastIndexedAt = r.last
  }
  const edgesByKind: Record<string, number> = {}
  for (const r of edgeRows) edgesByKind[r.kind] = Number(r.n)

  return { nodesByKind, edgesByKind, lastIndexedAt }
}

export interface PersonSignals {
  person: { id: string; name: string }
  meetings: { id: string; label: string; occurredAt: string | null }[]
  commitments: { id: string; label: string; occurredAt: string | null; owner: string | null }[]
  whatsapp: { id: string; label: string; summary: string | null; occurredAt: string | null }[]
  /** Subject + snippet only, with a deep link into the thread in Gmail. */
  emails: {
    id: string
    subject: string
    snippet: string | null
    occurredAt: string | null
    messageCount: number
    gmailUrl: string | null
  }[]
  lastSignalAt: string | null
}

/** Every world-model node reachable from one person, newest first. */
export async function personSignals(db: Db, personId: string): Promise<PersonSignals | null> {
  const [person] = await db.select({ id: people.id, name: people.name }).from(people).where(eq(people.id, personId))
  if (!person) return null

  const outgoing = await db
    .select({ toId: harnessEdges.toId, kind: harnessEdges.kind, attrs: harnessEdges.attrs })
    .from(harnessEdges)
    .where(eq(harnessEdges.fromId, nodeId('person', personId)))

  const targetIds = [...new Set(outgoing.map((e) => e.toId))]
  if (targetIds.length === 0) {
    return { person, meetings: [], commitments: [], whatsapp: [], emails: [], lastSignalAt: null }
  }

  const fetched: Awaited<ReturnType<typeof fetchNodes>> = []
  for (let i = 0; i < targetIds.length; i += 200) {
    fetched.push(...(await fetchNodes(db, targetIds.slice(i, i + 200))))
  }
  // The graph keeps nodes for rows that have since been closed or deleted. A commitment the owner
  // dismissed, or a meeting that no longer exists, must not be served to an agent as a live signal.
  const entityIdOf = (id: string) => id.slice(id.indexOf(':') + 1)
  const commitmentIds = fetched.filter((n) => n.kind === 'commitment').map((n) => entityIdOf(n.id))
  const meetingIds = fetched.filter((n) => n.kind === 'meeting').map((n) => entityIdOf(n.id))
  const liveCommitments = new Set<string>()
  for (let i = 0; i < commitmentIds.length; i += 200) {
    const rows = await db
      .select({ id: commitments.id, status: commitments.status })
      .from(commitments)
      .where(inArray(commitments.id, commitmentIds.slice(i, i + 200)))
    for (const row of rows) if (row.status === 'proposed' || row.status === 'accepted') liveCommitments.add(row.id)
  }
  const liveMeetings = new Set<string>()
  for (let i = 0; i < meetingIds.length; i += 200) {
    const rows = await db.select({ id: meetings.id }).from(meetings).where(inArray(meetings.id, meetingIds.slice(i, i + 200)))
    for (const row of rows) liveMeetings.add(row.id)
  }
  const targets = fetched.filter((n) => {
    if (n.kind === 'commitment') return liveCommitments.has(entityIdOf(n.id))
    if (n.kind === 'meeting') return liveMeetings.has(entityIdOf(n.id))
    return true
  })
  const byId = new Map(targets.map((n) => [n.id, n]))
  const ownerByTarget = new Map(
    outgoing.map((e) => [e.toId, (safeParse(e.attrs) as { owner?: string } | null)?.owner ?? null]),
  )

  const pick = (kind: string) =>
    targets
      .filter((n) => n.kind === kind)
      .sort((a, b) => (b.occurredAt ?? '').localeCompare(a.occurredAt ?? ''))

  let lastSignalAt: string | null = null
  for (const n of targets) {
    if (n.occurredAt && (!lastSignalAt || n.occurredAt > lastSignalAt)) lastSignalAt = n.occurredAt
  }

  return {
    person,
    meetings: pick('meeting')
      .slice(0, 10)
      .map((n) => ({ id: n.id, label: n.label, occurredAt: n.occurredAt })),
    commitments: pick('commitment')
      .slice(0, 10)
      .map((n) => ({ id: n.id, label: n.label, occurredAt: n.occurredAt, owner: ownerByTarget.get(n.id) ?? null })),
    whatsapp: pick('whatsapp_signal')
      .slice(0, 10)
      .map((n) => ({ id: n.id, label: n.label, summary: n.summary, occurredAt: n.occurredAt })),
    emails: pick('email_thread')
      .slice(0, 10)
      .map((n) => {
        const attrs = safeParse(n.attrs) as { gmailUrl?: string | null; messageCount?: number } | null
        return {
          id: n.id,
          subject: n.label,
          snippet: n.summary,
          occurredAt: n.occurredAt,
          messageCount: attrs?.messageCount ?? 1,
          gmailUrl: attrs?.gmailUrl ?? null,
        }
      }),
    lastSignalAt,
  }
  function safeParse(raw: string | null): unknown {
    if (!raw) return null
    try {
      return JSON.parse(raw)
    } catch {
      return null
    }
  }
}

async function fetchNodes(db: Db, ids: string[]) {
  return db
    .select({
      id: harnessNodes.id,
      kind: harnessNodes.kind,
      label: harnessNodes.label,
      summary: harnessNodes.summary,
      attrs: harnessNodes.attrs,
      occurredAt: harnessNodes.occurredAt,
    })
    .from(harnessNodes)
    .where(inArray(harnessNodes.id, ids))
}

// ─── Topics (spec: harness-project-topic-nodes) ─────────────────────────────

/** A topic needs this many distinct sources (meetings, tasks, groups, memories) to become a node. */
export const TOPIC_MIN_SOURCES = 2

export interface TopicDraft {
  token: string
  sourceCount: number
  meetingIds: string[]
  taskIds: string[]
  groupNames: string[]
}

/**
 * Pure counting step — exported for tests. Tokens that are part of a project name are skipped:
 * the project node already covers them.
 */
export function countTopicSources(
  sources: Array<{ key: string; kind: 'meeting' | 'task' | 'group' | 'memory'; id: string; text: string }>,
  projectNames: string[],
  minSources = TOPIC_MIN_SOURCES,
): TopicDraft[] {
  const projectTokens = new Set(projectNames.flatMap((n) => topicTokens(n)))
  const byToken = new Map<string, { keys: Set<string>; meetingIds: Set<string>; taskIds: Set<string>; groups: Set<string> }>()
  for (const src of sources) {
    for (const token of topicTokens(src.text)) {
      if (projectTokens.has(token)) continue
      const entry = byToken.get(token) ?? { keys: new Set(), meetingIds: new Set(), taskIds: new Set(), groups: new Set() }
      entry.keys.add(src.key)
      if (src.kind === 'meeting') entry.meetingIds.add(src.id)
      if (src.kind === 'task') entry.taskIds.add(src.id)
      if (src.kind === 'group') entry.groups.add(src.text)
      byToken.set(token, entry)
    }
  }
  return [...byToken.entries()]
    .filter(([, e]) => e.keys.size >= minSources)
    .map(([token, e]) => ({
      token,
      sourceCount: e.keys.size,
      meetingIds: [...e.meetingIds],
      taskIds: [...e.taskIds],
      groupNames: [...e.groups],
    }))
    .sort((a, b) => b.sourceCount - a.sourceCount)
    .slice(0, SCOPE_LIMIT)
}

async function collectTopics(
  db: Db,
  meetingRows: Array<{ id: string; title: string }>,
  projectNames: string[],
  windowStartDate: string,
): Promise<TopicDraft[]> {
  const sources: Parameters<typeof countTopicSources>[0] = []
  for (const m of meetingRows) sources.push({ key: `meeting:${m.id}`, kind: 'meeting', id: m.id, text: m.title })
  const meetingIds = meetingRows.map((m) => m.id)
  for (let i = 0; i < meetingIds.length; i += 200) {
    const chunk = meetingIds.slice(i, i + 200)
    const analyses = await db
      .select({ meetingId: meetingAnalyses.meetingId, topic: meetingAnalyses.topic })
      .from(meetingAnalyses)
      .where(inArray(meetingAnalyses.meetingId, chunk))
    for (const a of analyses) {
      if (a.topic && a.meetingId) sources.push({ key: `meeting:${a.meetingId}`, kind: 'meeting', id: a.meetingId, text: a.topic })
    }
  }
  const openTasks = await db
    .select({ id: tasks.id, title: tasks.title })
    .from(tasks)
    .where(and(eq(tasks.done, false), gte(tasks.updatedAt, windowStartDate)))
    .limit(SCOPE_LIMIT)
  for (const t of openTasks) sources.push({ key: `task:${t.id}`, kind: 'task', id: t.id, text: t.title })
  const groups = await db.select({ jid: whatsappGroups.jid, name: whatsappGroups.name }).from(whatsappGroups)
  for (const g of groups) if (g.name) sources.push({ key: `group:${g.jid}`, kind: 'group', id: g.jid, text: g.name })
  const memoryTopics = await db
    .select({ memoryId: memoryLinks.memoryId, token: memoryLinks.entityId })
    .from(memoryLinks)
    .where(eq(memoryLinks.entityKind, 'topic'))
  for (const mt of memoryTopics) sources.push({ key: `memory:${mt.memoryId}`, kind: 'memory', id: mt.memoryId, text: mt.token.toUpperCase().length <= 3 ? mt.token.toUpperCase() : mt.token })
  return countTopicSources(sources, projectNames)
}

// ─── Reconcile (spec: harness-sources-and-coverage, section D) ──────────────

export interface ReconcileResult {
  nodesDeleted: number
  edgesDeleted: number
}

/**
 * The indexer only ever added. A commitment the owner dismissed, a meeting that was deleted,
 * a thread that was removed: their nodes stayed and were served to agents as live signals.
 * This deletes every node whose source row is gone (or, for commitments, closed), then every
 * edge left pointing at nothing, and the one edge kind nothing reads.
 */
export async function reconcileHarnessGraph(db: Db): Promise<ReconcileResult> {
  const count = async (table: typeof harnessNodes | typeof harnessEdges) =>
    Number((await db.select({ n: sql<number>`count(*)` }).from(table))[0]?.n ?? 0)
  const nodesBefore = await count(harnessNodes)
  const edgesBefore = await count(harnessEdges)

  const gone = (kind: string, liveIds: Parameters<typeof notInArray>[1]) =>
    db.delete(harnessNodes).where(and(eq(harnessNodes.kind, kind), notInArray(harnessNodes.entityId, liveIds)))
  await gone('person', db.select({ id: people.id }).from(people))
  await gone('meeting', db.select({ id: meetings.id }).from(meetings))
  await gone('commitment', db.select({ id: commitments.id }).from(commitments).where(inArray(commitments.status, ['proposed', 'accepted'])))
  await gone('task', db.select({ id: tasks.id }).from(tasks))
  await gone('project', db.select({ id: projects.id }).from(projects))
  await gone('email_thread', db.select({ id: personEmailThreads.id }).from(personEmailThreads))
  await gone('voice_recording', db.select({ id: voiceRecordings.id }).from(voiceRecordings))
  await gone('analysis', db.select({ id: meetingAnalyses.id }).from(meetingAnalyses))

  await db.delete(harnessEdges).where(eq(harnessEdges.kind, 'TRIGGERED_SPEND'))
  const nodeIds = db.select({ id: harnessNodes.id }).from(harnessNodes)
  await db.delete(harnessEdges).where(or(notInArray(harnessEdges.fromId, nodeIds), notInArray(harnessEdges.toId, nodeIds)))

  return { nodesDeleted: nodesBefore - (await count(harnessNodes)), edgesDeleted: edgesBefore - (await count(harnessEdges)) }
}
