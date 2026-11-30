/**
 * Behavioral detectors (docs/specs/harness-behavioral-insights.md, phase 2).
 *
 * Deterministic: they count tags already written on completed analyses. Gemini never phrases
 * these, so a quoted line is always a line that really occurs in a transcript. Every window is
 * BEHAVIORAL_WINDOW_DAYS, every insight is about exactly one person, and a person who is muted
 * (`people.harness_behavioral = false`) or is the owner never gets one.
 */
import { and, eq, gte, inArray } from 'drizzle-orm'
import { meetingAnalyses, meetingPeople, meetings, people, slackDigestTags, type getDb } from '@ak-system/database'
import {
  BEHAVIORAL_TAGS_VERSION,
  BEHAVIORAL_WINDOW_DAYS,
  PERSON_TAG_LABELS,
  SELF_TAG_LABELS,
  isPersonTag,
  isSelfTag,
  type PersonTag,
  type SelfTag,
  type StoredPersonTag,
} from '@ak-system/types'
import { getSelfPersonIds } from './self-person'
import { nodeId } from './harness-context'
import type { HarnessInsightDraft, InsightSource } from './harness-reasoner'
import { localDay } from '../lib/local-day'

type Db = ReturnType<typeof getDb>

export const BEHAVIORAL_INSIGHT_KINDS = [
  'recurring_self_pattern',
  'person_need_resurfaced',
  'score_decline',
  'unclosed_goal_setting',
  'relationship_coaching',
] as const

const BEHAVIORAL_KIND_SET = new Set<string>(BEHAVIORAL_INSIGHT_KINDS)

export function isBehavioralKind(kind: string): boolean {
  return BEHAVIORAL_KIND_SET.has(kind)
}

/** At least this many conversations with the same person before a pattern is claimed. */
export const MIN_PATTERN_SOURCES = 3
/** Behavioral cards live this long; they refresh every run while the evidence still holds. */
export const BEHAVIORAL_TTL_DAYS = 21
/** One run never emits more than this many behavioral drafts. */
export const MAX_BEHAVIORAL_DRAFTS = 6

export interface AnalysisFact {
  id: string
  meetingId: string
  /** YYYY-MM-DD */
  date: string
  score: number | null
  improveTags: SelfTag[]
  personTags: StoredPersonTag[]
  hasActionItems: boolean
  workspaceIds: string[]
  /** Where the conversation happened. Slack digests have no score and no action items. */
  origin: 'meeting' | 'slack'
  /** The non-owner attendees of the meeting. */
  personIds: string[]
}

function shortDate(iso: string): string {
  const [, m, d] = iso.slice(0, 10).split('-')
  return m && d ? `${Number(d)}.${Number(m)}` : iso
}

function parseArray(raw: string | null): unknown[] {
  if (!raw) return []
  try {
    const v = JSON.parse(raw)
    return Array.isArray(v) ? v : []
  } catch {
    return []
  }
}

/** Tagged, completed analyses in the window, each with its non-owner attendees. */
export async function loadAnalysisFacts(db: Db, now: Date): Promise<AnalysisFact[]> {
  const since = new Date(now.getTime() - BEHAVIORAL_WINDOW_DAYS * 86400000).toISOString()
  const slackFacts = await loadSlackFacts(db, since)
  const rows = await db
    .select({
      id: meetingAnalyses.id,
      meetingId: meetingAnalyses.meetingId,
      score: meetingAnalyses.score,
      improveTags: meetingAnalyses.improveTags,
      personTags: meetingAnalyses.personTags,
      actionItems: meetingAnalyses.actionItemsJson,
      workspaceIds: meetingAnalyses.workspaceIds,
      createdAt: meetingAnalyses.createdAt,
      meetingDate: meetings.date,
    })
    .from(meetingAnalyses)
    .innerJoin(meetings, eq(meetings.id, meetingAnalyses.meetingId))
    .where(
      and(
        eq(meetingAnalyses.status, 'completed'),
        gte(meetingAnalyses.createdAt, since),
        gte(meetingAnalyses.tagsVersion, BEHAVIORAL_TAGS_VERSION),
      ),
    )
  if (rows.length === 0) return slackFacts

  const links = await db
    .select({ meetingId: meetingPeople.meetingId, personId: meetingPeople.personId })
    .from(meetingPeople)
    .where(inArray(meetingPeople.meetingId, [...new Set(rows.map((r) => r.meetingId))]))
  const selfIds = await getSelfPersonIds(db)
  const byMeeting = new Map<string, string[]>()
  for (const l of links) {
    if (selfIds.has(l.personId)) continue
    byMeeting.set(l.meetingId, [...(byMeeting.get(l.meetingId) ?? []), l.personId])
  }

  const meetingFacts: AnalysisFact[] = rows.map((r) => ({
    origin: 'meeting' as const,
    id: r.id,
    meetingId: r.meetingId,
    date: r.meetingDate ? r.meetingDate.slice(0, 10) : localDay(r.createdAt),
    score: r.score,
    improveTags: parseArray(r.improveTags).filter(isSelfTag),
    personTags: (parseArray(r.personTags) as StoredPersonTag[]).filter(
      (t) => t && isPersonTag(t.tag),
    ),
    hasActionItems: parseArray(r.actionItems).length > 0,
    workspaceIds: parseArray(r.workspaceIds).filter((x): x is string => typeof x === 'string'),
    personIds: byMeeting.get(r.meetingId) ?? [],
  }))
  return [...meetingFacts, ...slackFacts]
}

/** Tagged Slack digests in the window. Only DMs carry a person; channels contribute no person-level facts. */
async function loadSlackFacts(db: Db, sinceIso: string): Promise<AnalysisFact[]> {
  const selfIds = await getSelfPersonIds(db)
  const rows = await db
    .select()
    .from(slackDigestTags)
    .where(and(gte(slackDigestTags.tagsVersion, BEHAVIORAL_TAGS_VERSION), gte(slackDigestTags.day, sinceIso.slice(0, 10))))
  return rows.map((r) => ({
    origin: 'slack' as const,
    id: r.id,
    meetingId: r.channelId,
    date: r.day,
    score: null,
    improveTags: parseArray(r.improveTags).filter(isSelfTag),
    personTags: (parseArray(r.personTags) as StoredPersonTag[]).filter((t) => t && isPersonTag(t.tag)),
    hasActionItems: true,
    workspaceIds: parseArray(r.workspaceIds).filter((x): x is string => typeof x === 'string'),
    personIds: r.personId && !selfIds.has(r.personId) ? [r.personId] : [],
  }))
}

/** People who may be the subject of an insight: confirmed, not muted, not the owner. */
async function eligiblePeople(db: Db, ids: string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map()
  const rows = await db
    .select({ id: people.id, name: people.name })
    .from(people)
    .where(and(inArray(people.id, ids), eq(people.status, 'confirmed'), eq(people.harnessBehavioral, true)))
  return new Map(rows.map((r) => [r.id, r.name]))
}

function analysisSource(a: AnalysisFact, quote?: string | null): InsightSource & Record<string, unknown> {
  return {
    nodeId: nodeId('analysis', a.id),
    kind: 'analysis',
    label: `${a.origin === 'slack' ? 'Slack' : 'שיחה'} ${shortDate(a.date)}`,
    analysisId: a.id,
    date: a.date,
    ...(quote ? { quote } : {}),
  }
}

/** Facts grouped per non-owner attendee, oldest first. */
function groupByPerson(facts: AnalysisFact[]): Map<string, AnalysisFact[]> {
  const out = new Map<string, AnalysisFact[]>()
  for (const f of facts) {
    for (const pid of f.personIds) out.set(pid, [...(out.get(pid) ?? []), f])
  }
  for (const list of out.values()) list.sort((a, b) => a.date.localeCompare(b.date))
  return out
}

/** Who a person tag is about: its own personId, else the sole non-owner attendee. */
function tagSubject(tag: StoredPersonTag, fact: AnalysisFact): string | null {
  if (tag.personId) return tag.personId
  return fact.personIds.length === 1 ? fact.personIds[0] : null
}

type PersonNames = Map<string, string>

/** The same thing the owner does, again and again, with the same person. */
export function detectRecurringSelfPattern(byPerson: Map<string, AnalysisFact[]>, names: PersonNames): HarnessInsightDraft[] {
  const out: HarnessInsightDraft[] = []
  for (const [personId, facts] of byPerson) {
    const name = names.get(personId)
    if (!name) continue
    const bySelfTag = new Map<SelfTag, AnalysisFact[]>()
    for (const f of facts) for (const t of f.improveTags) bySelfTag.set(t, [...(bySelfTag.get(t) ?? []), f])
    const [top] = [...bySelfTag.entries()].filter(([, list]) => list.length >= MIN_PATTERN_SOURCES).sort((a, b) => b[1].length - a[1].length)
    if (!top) continue
    const [tag, list] = top
    out.push({
      kind: 'recurring_self_pattern',
      title: `${name} — דפוס חוזר שלך: ${SELF_TAG_LABELS[tag]}`,
      body: `זה הופיע ב-${list.length} מתוך ${facts.length} השיחות איתו/ה ב-${BEHAVIORAL_WINDOW_DAYS} הימים האחרונים (${list.map((a) => shortDate(a.date)).join(', ')}). שווה לשנות משהו אחד בשיחה הבאה.`,
      severity: 'attention',
      score: Math.min(0.9, 0.55 + list.length * 0.08),
      personId,
      sources: [{ nodeId: nodeId('person', personId), kind: 'person', label: name }, ...list.map((a) => analysisSource(a))],
      dedupeKey: `recurring_self_pattern:${personId}:${tag}`,
      ttlDays: BEHAVIORAL_TTL_DAYS,
    })
  }
  return out
}

/** A need the person raised once and raised again. Only verified quotes count. */
export function detectPersonNeedResurfaced(facts: AnalysisFact[], names: PersonNames): HarnessInsightDraft[] {
  const hits = new Map<string, { personId: string; tag: PersonTag; items: { fact: AnalysisFact; quote: string }[] }>()
  for (const f of facts) {
    for (const t of f.personTags) {
      if (!t.verified || !t.quote) continue
      const personId = tagSubject(t, f)
      if (!personId) continue
      const key = `${personId}:${t.tag}`
      const entry = hits.get(key) ?? { personId, tag: t.tag, items: [] }
      if (!entry.items.some((i) => i.fact.id === f.id)) entry.items.push({ fact: f, quote: t.quote })
      hits.set(key, entry)
    }
  }
  const out: HarnessInsightDraft[] = []
  for (const { personId, tag, items } of hits.values()) {
    const name = names.get(personId)
    if (!name || items.length < 2) continue
    items.sort((a, b) => a.fact.date.localeCompare(b.fact.date))
    const latest = items[items.length - 1]
    out.push({
      kind: 'person_need_resurfaced',
      title: `${name} — עלה שוב: ${PERSON_TAG_LABELS[tag]}`,
      body: `${items.length} שיחות ב-${BEHAVIORAL_WINDOW_DAYS} הימים האחרונים. ב-${shortDate(latest.fact.date)}: "${latest.quote}"`,
      severity: 'attention',
      score: Math.min(0.9, 0.6 + items.length * 0.07),
      personId,
      sources: [
        { nodeId: nodeId('person', personId), kind: 'person', label: name },
        ...items.map((i) => analysisSource(i.fact, i.quote)),
      ],
      dedupeKey: `person_need_resurfaced:${personId}:${tag}`,
      ttlDays: BEHAVIORAL_TTL_DAYS,
    })
  }
  return out
}

/** Three scored conversations in a row, each lower than the last, dropping at least two points. */
export function detectScoreDecline(byPerson: Map<string, AnalysisFact[]>, names: PersonNames): HarnessInsightDraft[] {
  const out: HarnessInsightDraft[] = []
  for (const [personId, facts] of byPerson) {
    const name = names.get(personId)
    if (!name) continue
    const scored = facts.filter((f) => typeof f.score === 'number')
    if (scored.length < MIN_PATTERN_SOURCES) continue
    const last = scored.slice(-MIN_PATTERN_SOURCES)
    const scores = last.map((f) => f.score as number)
    const falling = scores.every((s, i) => i === 0 || s < scores[i - 1])
    if (!falling || scores[0] - scores[scores.length - 1] < 2) continue
    out.push({
      kind: 'score_decline',
      title: `${name} — איכות השיחות יורדת`,
      body: `הציון ירד ${scores.join(' ← ')} בשלוש השיחות האחרונות (${last.map((f) => shortDate(f.date)).join(', ')}).`,
      severity: 'attention',
      score: Math.min(0.85, 0.5 + (scores[0] - scores[scores.length - 1]) * 0.08),
      personId,
      sources: [{ nodeId: nodeId('person', personId), kind: 'person', label: name }, ...last.map((a) => analysisSource(a))],
      dedupeKey: `score_decline:${personId}`,
      ttlDays: BEHAVIORAL_TTL_DAYS,
    })
  }
  return out
}

/** Goals or expectations left vague or open in two conversations, with nothing agreed either time. */
export function detectUnclosedGoalSetting(byPerson: Map<string, AnalysisFact[]>, names: PersonNames): HarnessInsightDraft[] {
  const out: HarnessInsightDraft[] = []
  for (const [personId, facts] of byPerson) {
    const name = names.get(personId)
    if (!name) continue
    const open = facts.filter(
      (f) => !f.hasActionItems && (f.improveTags.includes('no_closure') || f.improveTags.includes('vague_expectations')),
    )
    if (open.length < 2) continue
    out.push({
      kind: 'unclosed_goal_setting',
      title: `${name} — שיחות נסגרות בלי הגדרת יעד`,
      body: `ב-${open.length} שיחות (${open.map((a) => shortDate(a.date)).join(', ')}) לא נקבעה החלטה או ציפייה ברורה. בשיחה הבאה: לסיים עם משפט אחד של מה, מי ועד מתי.`,
      severity: 'attention',
      score: Math.min(0.8, 0.5 + open.length * 0.07),
      personId,
      sources: [{ nodeId: nodeId('person', personId), kind: 'person', label: name }, ...open.map((a) => analysisSource(a))],
      dedupeKey: `unclosed_goal_setting:${personId}`,
      ttlDays: BEHAVIORAL_TTL_DAYS,
    })
  }
  return out
}

/** All four detectors over the last 30 days. A failed load throws: the reasoner records it as unknown, not as clear. */
export async function runBehavioralDetectors(db: Db, now = new Date()): Promise<HarnessInsightDraft[]> {
  const facts = await loadAnalysisFacts(db, now)
  if (facts.length === 0) return []
  const byPerson = groupByPerson(facts)
  const names = await eligiblePeople(db, [...byPerson.keys()])
  const drafts = [
    ...detectRecurringSelfPattern(byPerson, names),
    ...detectPersonNeedResurfaced(facts, names),
    ...detectScoreDecline(byPerson, names),
    ...detectUnclosedGoalSetting(byPerson, names),
  ]
  // One card per person and kind is guaranteed by dedupeKey. The ceiling of MAX_BEHAVIORAL_DRAFTS
  // is applied when the list is read (harness-reasoner `applyReadCuts`), so a card cut today is not retired.
  return drafts.sort((a, b) => b.score - a.score)
}
