/**
 * Which world(s) a conversation or a person belongs to (docs/specs/harness-behavioral-insights.md).
 * Uses the existing model: `workspaces` + `person_workspaces` (many-to-many). A person may belong to
 * several (Dor Perez: Dragontail and DAZ). `personal` worlds get gentler, non-evaluative treatment.
 */
import { eq } from 'drizzle-orm'
import { meetingPeople, meetings, type getDb } from '@ak-system/database'
import { listAffiliations, type PersonAffiliation } from './person-workspaces'

type Db = ReturnType<typeof getDb>

export type { PersonAffiliation } from './person-workspaces'
/**
 * Pure rule: an explicit meeting workspace wins; otherwise the worlds shared by every participant;
 * if nothing is shared (or there are no participants with worlds), the union of their worlds so the
 * insight is never silently dropped. Result is sorted and deduped.
 */
export function pickConversationWorkspaces(
  meetingWorkspaceId: string | null | undefined,
  byPerson: Map<string, PersonAffiliation[]>,
): string[] {
  if (meetingWorkspaceId) return [meetingWorkspaceId]
  const lists = [...byPerson.values()].map((l) => new Set(l.map((a) => a.workspaceId)))
  if (lists.length === 0) return []
  const shared = [...lists[0]!].filter((id) => lists.every((s) => s.has(id)))
  if (shared.length > 0) return shared.sort()
  return [...new Set(lists.flatMap((s) => [...s]))].sort()
}

export async function resolveMeetingWorkspaces(db: Db, meetingId: string): Promise<string[]> {
  const [m] = await db.select({ workspaceId: meetings.workspaceId }).from(meetings).where(eq(meetings.id, meetingId)).limit(1)
  const attendees = await db.select({ personId: meetingPeople.personId }).from(meetingPeople).where(eq(meetingPeople.meetingId, meetingId))
  const byPerson = await listAffiliations(db, attendees.map((a) => a.personId))
  return pickConversationWorkspaces(m?.workspaceId, byPerson)
}

/** True when every workspace is `personal`: only relational, non-evaluative detectors apply. */
export function isPersonalOnly(kinds: (string | null)[]): boolean {
  return kinds.length > 0 && kinds.every((k) => k === 'personal')
}
