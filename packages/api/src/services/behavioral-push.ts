/**
 * Which behavioral insights are pushed, and when (docs/specs/harness-behavioral-insights.md).
 *  - urgent: immediately, at most one per day
 *  - attention: one Sunday digest of up to 3
 *  - never for a person in a `personal`-only world, never for a muted person
 * The push text is always generic: a lock screen must not read "Shani is overloaded".
 */
import { and, eq, gte, inArray } from 'drizzle-orm'
import { harnessInsights, people, type getDb } from '@ak-system/database'
import { isBehavioralKind } from './behavioral-detectors'
import { isPersonalOnly } from './person-affiliation'
import { listAffiliations } from './person-workspaces'

type Db = ReturnType<typeof getDb>

export const BEHAVIORAL_PUSH_TYPE = 'behavioral_insight'
export const BEHAVIORAL_DIGEST_MAX = 3
export const BEHAVIORAL_URGENT_PER_DAY = 1
export const BEHAVIORAL_GENERIC_TEXT = 'יש לך תובנה חדשה על שיחה. פתח/י את ARO לפרטים.'

export interface BehavioralPushCandidate {
  id: string
  kind: string
  severity: string
  personId: string | null
  notifiedAt: string | null
}

/** Israel local weekday: 0 = Sunday. */
export function israelWeekday(now: Date): number {
  const name = new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone: 'Asia/Jerusalem' }).format(now)
  return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(name)
}

/** Israel local hour 0-23. */
export function israelHour(now: Date): number {
  const h = new Intl.DateTimeFormat('en-US', { hour: '2-digit', hour12: false, timeZone: 'Asia/Jerusalem' }).format(now)
  return Number(h) % 24
}

/** The Sunday digest goes out from this local hour on, never in the small hours. */
export const BEHAVIORAL_DIGEST_HOUR = 9

/** Pure selection. `blockedPersonIds` = muted or personal-only people. */
export function selectBehavioralToPush<T extends BehavioralPushCandidate>(
  insights: T[],
  opts: { now: Date; urgentPushedToday: number; blockedPersonIds: Set<string> },
): T[] {
  const eligible = insights.filter(
    (i) => isBehavioralKind(i.kind) && !i.notifiedAt && !(i.personId && opts.blockedPersonIds.has(i.personId)),
  )
  const urgentRoom = Math.max(0, BEHAVIORAL_URGENT_PER_DAY - opts.urgentPushedToday)
  const urgent = eligible.filter((i) => i.severity === 'urgent').slice(0, urgentRoom)
  const attention =
    israelWeekday(opts.now) === 0 && israelHour(opts.now) >= BEHAVIORAL_DIGEST_HOUR
      ? eligible.filter((i) => i.severity === 'attention').slice(0, BEHAVIORAL_DIGEST_MAX)
      : []
  return [...urgent, ...attention]
}

/** Muted people plus people whose every world is `personal`. */
export async function blockedBehavioralPersonIds(db: Db, personIds: string[]): Promise<Set<string>> {
  const ids = [...new Set(personIds)]
  if (ids.length === 0) return new Set()
  const blocked = new Set<string>()
  const muted = await db
    .select({ id: people.id })
    .from(people)
    .where(and(inArray(people.id, ids), eq(people.harnessBehavioral, false)))
  for (const m of muted) blocked.add(m.id)
  const affiliations = await listAffiliations(db, ids)
  for (const [personId, list] of affiliations) {
    if (isPersonalOnly(list.map((a) => a.workspaceKind))) blocked.add(personId)
  }
  return blocked
}

/** Urgent behavioral pushes already sent since local midnight (approximated as the last 24h). */
export async function urgentBehavioralPushedToday(db: Db, now: Date): Promise<number> {
  const since = new Date(now.getTime() - 86400000).toISOString()
  const rows = await db
    .select({ kind: harnessInsights.kind })
    .from(harnessInsights)
    .where(and(eq(harnessInsights.severity, 'urgent'), gte(harnessInsights.notifiedAt, since)))
  return rows.filter((r) => isBehavioralKind(r.kind)).length
}
