/**
 * "What am I doing with this person" — the per-person behavioral view
 * (docs/specs/harness-behavioral-insights.md). Counts tags over the 30-day window, grouped by
 * world, plus the open behavioral insights for that person.
 */
import { eq, inArray } from 'drizzle-orm'
import { people, workspaces, type getDb } from '@ak-system/database'
import {
  BEHAVIORAL_WINDOW_DAYS,
  PERSON_TAG_LABELS,
  SELF_TAG_LABELS,
  type PersonTag,
  type SelfTag,
} from '@ak-system/types'
import { MIN_PATTERN_SOURCES, isBehavioralKind, loadAnalysisFacts } from './behavioral-detectors'
import { listOpenInsights, type StoredInsight } from './harness-reasoner'

type Db = ReturnType<typeof getDb>

export interface TagCount<T extends string> {
  tag: T
  label: string
  count: number
}

export interface CoachingGroup {
  workspaceId: string | null
  workspaceName: string
  conversations: number
  selfTags: TagCount<SelfTag>[]
  personTags: TagCount<PersonTag>[]
}

export interface PersonCoaching {
  enabled: boolean
  windowDays: number
  conversations: number
  minConversations: number
  /** Fewer than `minConversations` tagged conversations: show the counter, not conclusions. */
  insufficient: boolean
  groups: CoachingGroup[]
  insights: StoredInsight[]
}

function tally<T extends string>(items: T[], labels: Record<T, string>): TagCount<T>[] {
  const counts = new Map<T, number>()
  for (const t of items) counts.set(t, (counts.get(t) ?? 0) + 1)
  return [...counts.entries()]
    .map(([tag, count]) => ({ tag, label: labels[tag], count }))
    .sort((a, b) => b.count - a.count)
}

export async function personCoaching(db: Db, personId: string, now = new Date()): Promise<PersonCoaching> {
  const [person] = await db.select({ enabled: people.harnessBehavioral }).from(people).where(eq(people.id, personId)).limit(1)
  const enabled = person?.enabled !== false

  const facts = (await loadAnalysisFacts(db, now)).filter((f) => f.personIds.includes(personId))
  const wsIds = [...new Set(facts.flatMap((f) => f.workspaceIds))]
  const wsRows = wsIds.length ? await db.select({ id: workspaces.id, name: workspaces.name }).from(workspaces).where(inArray(workspaces.id, wsIds)) : []
  const wsName = new Map(wsRows.map((w) => [w.id, w.name]))

  const buckets = new Map<string | null, typeof facts>()
  for (const f of facts) {
    const keys: (string | null)[] = f.workspaceIds.length ? f.workspaceIds : [null]
    for (const k of keys) buckets.set(k, [...(buckets.get(k) ?? []), f])
  }
  const groups: CoachingGroup[] = [...buckets.entries()].map(([workspaceId, list]) => ({
    workspaceId,
    workspaceName: workspaceId ? wsName.get(workspaceId) ?? 'עולם' : 'כללי',
    conversations: list.length,
    selfTags: tally(list.flatMap((f) => f.improveTags), SELF_TAG_LABELS),
    personTags: tally(
      list.flatMap((f) => f.personTags.filter((t) => !t.personId || t.personId === personId).map((t) => t.tag)),
      PERSON_TAG_LABELS,
    ),
  }))

  const insights = enabled
    ? (await listOpenInsights(db, { limit: 100, now })).filter((i) => i.personId === personId && isBehavioralKind(i.kind))
    : []

  return {
    enabled,
    windowDays: BEHAVIORAL_WINDOW_DAYS,
    conversations: facts.length,
    minConversations: MIN_PATTERN_SOURCES,
    insufficient: facts.length < MIN_PATTERN_SOURCES,
    groups: enabled ? groups : [],
    insights,
  }
}

export async function setPersonBehavioral(db: Db, personId: string, enabled: boolean): Promise<void> {
  await db.update(people).set({ harnessBehavioral: enabled }).where(eq(people.id, personId))
}
