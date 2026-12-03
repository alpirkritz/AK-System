/**
 * Worlds and the workspaces inside them.
 * A row with parentId = null is a world. A row with a parent is a workspace, one level deep.
 * Nothing here moves existing rows on its own — parenting and merging are explicit.
 */
import {
  getDb,
  meetingSeries,
  meetings,
  personWorkspaces,
  projects,
  tasks,
  workspaceNotionDatabases,
  workspaces,
} from '@ak-system/database'
import { and, eq, inArray, isNotNull, ne } from 'drizzle-orm'
import { moveEntityMemoryLinks } from './memory-relevance'

type Db = ReturnType<typeof getDb>

export async function expandWorkspaceFilter(db: Db, workspaceId: string): Promise<string[]> {
  const children = await db
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(eq(workspaces.parentId, workspaceId))
  return [workspaceId, ...children.map((c) => c.id)]
}

/** A workspace may only sit directly under a world. A world cannot be placed under anything. */
export async function assertValidParent(db: Db, id: string | null, parentId: string | null): Promise<void> {
  if (!parentId) return
  if (id && parentId === id) throw new Error('עולם לא יכול להיות מתחת לעצמו')
  const [parent] = await db.select().from(workspaces).where(eq(workspaces.id, parentId))
  if (!parent) throw new Error('העולם לא נמצא')
  if (parent.parentId) throw new Error('סביבת עבודה יכולה לשבת רק מתחת לעולם, לא מתחת לסביבה אחרת')
  if (id) {
    const children = await db.select({ id: workspaces.id }).from(workspaces).where(eq(workspaces.parentId, id))
    if (children.length > 0) throw new Error('לעולם הזה יש סביבות עבודה — אי אפשר לשים אותו מתחת לעולם אחר')
  }
}

export interface MergeCounts {
  tasks: number
  projects: number
  meetings: number
  series: number
  people: number
  databases: number
}

async function countEq(db: Db, table: typeof tasks, column: typeof tasks.workspaceId, id: string): Promise<number> {
  const rows = await db.select({ id: table.id }).from(table).where(eq(column, id))
  return rows.length
}

export async function mergePreview(db: Db, fromId: string, intoId: string): Promise<MergeCounts> {
  await assertSameWorld(db, fromId, intoId)
  const [taskCount, projectCount, meetingCount, seriesCount, peopleRows, dbRows] = await Promise.all([
    countEq(db, tasks, tasks.workspaceId, fromId),
    countEq(db, projects, projects.workspaceId, fromId),
    countEq(db, meetings, meetings.workspaceId, fromId),
    countEq(db, meetingSeries, meetingSeries.workspaceId, fromId),
    db.select({ id: personWorkspaces.id }).from(personWorkspaces).where(eq(personWorkspaces.workspaceId, fromId)),
    db.select({ id: workspaceNotionDatabases.id }).from(workspaceNotionDatabases).where(eq(workspaceNotionDatabases.workspaceId, fromId)),
  ])
  return {
    tasks: taskCount,
    projects: projectCount,
    meetings: meetingCount,
    series: seriesCount,
    people: peopleRows.length,
    databases: dbRows.length,
  }
}

async function assertSameWorld(db: Db, fromId: string, intoId: string): Promise<void> {
  if (fromId === intoId) throw new Error('אי אפשר למזג סביבה עם עצמה')
  const rows = await db.select().from(workspaces).where(inArray(workspaces.id, [fromId, intoId]))
  const from = rows.find((r) => r.id === fromId)
  const into = rows.find((r) => r.id === intoId)
  if (!from || !into) throw new Error('סביבת העבודה לא נמצאה')
  const fromWorld = from.parentId ?? from.id
  const intoWorld = into.parentId ?? into.id
  if (fromWorld !== intoWorld) throw new Error('אפשר למזג רק סביבות בתוך אותו עולם')
  const children = await db.select({ id: workspaces.id }).from(workspaces).where(eq(workspaces.parentId, fromId))
  if (children.length > 0) throw new Error('קודם מעבירים את סביבות העבודה שבתוכו')
}

/** Moves everything that points at `fromId` onto `intoId`, then deletes `fromId`. */
export async function mergeWorkspaces(db: Db, fromId: string, intoId: string): Promise<MergeCounts> {
  const counts = await mergePreview(db, fromId, intoId)
  const now = new Date().toISOString()
  await db.update(tasks).set({ workspaceId: intoId, updatedAt: now }).where(eq(tasks.workspaceId, fromId))
  await db.update(tasks).set({ subWorldId: intoId, updatedAt: now }).where(eq(tasks.subWorldId, fromId))
  await db.update(projects).set({ workspaceId: intoId, updatedAt: now }).where(eq(projects.workspaceId, fromId))
  await db.update(meetings).set({ workspaceId: intoId, workspaceSource: 'manual', updatedAt: now }).where(eq(meetings.workspaceId, fromId))
  await db.update(meetingSeries).set({ workspaceId: intoId, updatedAt: now }).where(eq(meetingSeries.workspaceId, fromId))
  await db.update(workspaceNotionDatabases).set({ workspaceId: intoId }).where(eq(workspaceNotionDatabases.workspaceId, fromId))

  const movingPeople = await db.select().from(personWorkspaces).where(eq(personWorkspaces.workspaceId, fromId))
  const kept = await db.select({ personId: personWorkspaces.personId }).from(personWorkspaces).where(eq(personWorkspaces.workspaceId, intoId))
  const keptIds = new Set(kept.map((r) => r.personId))
  for (const row of movingPeople) {
    if (keptIds.has(row.personId)) {
      await db.delete(personWorkspaces).where(eq(personWorkspaces.id, row.id))
    } else {
      await db.update(personWorkspaces).set({ workspaceId: intoId, updatedAt: now }).where(eq(personWorkspaces.id, row.id))
    }
  }

  await moveEntityMemoryLinks(db, 'workspace', fromId, intoId)
  await db.delete(workspaces).where(eq(workspaces.id, fromId))
  return counts
}


/** workspaceId → the id of the world it sits in (a world maps to itself). */
export async function worldIdByWorkspace(db: Db): Promise<Map<string, string>> {
  const rows = await db.select({ id: workspaces.id, parentId: workspaces.parentId }).from(workspaces)
  return new Map(rows.map((r) => [r.id, r.parentId ?? r.id]))
}

/**
 * The world a meeting belongs to: its own workspace, else the one world every attendee with a world
 * shares. Null when it cannot be told — callers then do not filter by world.
 */
export async function meetingWorldId(
  db: Db,
  meeting: { workspaceId?: string | null } | null,
  attendeeIds: string[],
  worldOf: Map<string, string>,
): Promise<string | null> {
  if (meeting?.workspaceId) return worldOf.get(meeting.workspaceId) ?? null
  if (attendeeIds.length === 0) return null
  const rows = await db
    .select({ personId: personWorkspaces.personId, workspaceId: personWorkspaces.workspaceId })
    .from(personWorkspaces)
    .where(inArray(personWorkspaces.personId, attendeeIds))
  const perPerson = new Map<string, Set<string>>()
  for (const r of rows) {
    const world = worldOf.get(r.workspaceId)
    if (!world) continue
    if (!perPerson.has(r.personId)) perPerson.set(r.personId, new Set())
    perPerson.get(r.personId)!.add(world)
  }
  if (perPerson.size === 0) return null
  let common: Set<string> | null = null
  for (const worlds of perPerson.values()) {
    common = common ? new Set([...common].filter((w) => worlds.has(w))) : new Set(worlds)
  }
  return common && common.size === 1 ? [...common][0] : null
}

/**
 * Whether an item may appear in a meeting's prep. Another world's item never does. An item with
 * no world yet only does when it is explicitly linked (meeting / project / series), never by a
 * shared word in the title. With no known meeting world nothing is filtered.
 */
export function inMeetingWorld(
  itemWorld: string | null,
  meetingWorld: string | null,
  explicitlyLinked: boolean,
): boolean {
  if (!meetingWorld) return true
  if (itemWorld) return itemWorld === meetingWorld
  return explicitlyLinked
}


// ─── Membership vs. Notion destination (spec: world-membership-vs-notion-target) ──────────

export interface DestinationInfo {
  id: string
  name: string
  /** True when this destination is the world itself rather than one of its sub-worlds. */
  isWorld: boolean
  pushDefault: boolean
  databases: Array<{ id: string; notionDatabaseId: string; notionDatabaseName: string | null }>
}

/**
 * Where a task filed under this world can be synced to: the world itself when it holds Notion
 * databases directly, plus each sub-world that does. Sub-worlds without databases are still
 * offered as tags by the UI but are not destinations.
 */
export async function destinationsForWorld(db: Db, worldId: string): Promise<DestinationInfo[]> {
  const rows = await db.select().from(workspaces).where(inArray(workspaces.id, await expandWorkspaceFilter(db, worldId)))
  const links = await db
    .select()
    .from(workspaceNotionDatabases)
    .where(inArray(workspaceNotionDatabases.workspaceId, rows.map((r) => r.id)))
  const out: DestinationInfo[] = []
  for (const r of rows.sort((a, b) => (a.id === worldId ? -1 : b.id === worldId ? 1 : a.name.localeCompare(b.name)))) {
    const databases = links
      .filter((l) => l.workspaceId === r.id)
      .map((l) => ({ id: l.id, notionDatabaseId: l.notionDatabaseId, notionDatabaseName: l.notionDatabaseName }))
    if (databases.length === 0) continue
    out.push({ id: r.id, name: r.name, isWorld: r.id === worldId, pushDefault: Boolean(r.pushDefault), databases })
  }
  return out
}

/** At most one default destination per world: turning one on turns the others off. */
export async function setPushDefault(db: Db, workspaceId: string, value: boolean): Promise<void> {
  const [row] = await db.select().from(workspaces).where(eq(workspaces.id, workspaceId))
  if (!row) throw new Error('סביבת העבודה לא נמצאה')
  const now = new Date().toISOString()
  if (value) {
    const linked = await db
      .select({ id: workspaceNotionDatabases.id })
      .from(workspaceNotionDatabases)
      .where(eq(workspaceNotionDatabases.workspaceId, workspaceId))
      .limit(1)
    if (linked.length === 0) throw new Error('אין ל-' + row.name + ' בסיס נתונים מקושר ב-Notion')
    const family = await expandWorkspaceFilter(db, row.parentId ?? row.id)
    await db
      .update(workspaces)
      .set({ pushDefault: false, updatedAt: now })
      .where(and(inArray(workspaces.id, family), ne(workspaces.id, workspaceId)))
  }
  await db.update(workspaces).set({ pushDefault: value, updatedAt: now }).where(eq(workspaces.id, workspaceId))
}

export interface NormalizeCounts {
  tasks: number
  projects: number
  meetings: number
  series: number
}

/**
 * Items filed directly under a sub-world instead of its world. Normalizing lifts them to the
 * world and, for tasks, keeps the old sub-world as `subWorldId` (and marks Notion-backed tasks
 * as synced). Run by hand from settings — nothing calls this on deploy.
 */
export async function normalizeWorldPreview(db: Db, worldId: string): Promise<NormalizeCounts> {
  const subs = (await expandWorkspaceFilter(db, worldId)).filter((id) => id !== worldId)
  if (subs.length === 0) return { tasks: 0, projects: 0, meetings: 0, series: 0 }
  const [t, p, m, s] = await Promise.all([
    db.select({ id: tasks.id }).from(tasks).where(inArray(tasks.workspaceId, subs)),
    db.select({ id: projects.id }).from(projects).where(inArray(projects.workspaceId, subs)),
    db.select({ id: meetings.id }).from(meetings).where(inArray(meetings.workspaceId, subs)),
    db.select({ id: meetingSeries.id }).from(meetingSeries).where(inArray(meetingSeries.workspaceId, subs)),
  ])
  return { tasks: t.length, projects: p.length, meetings: m.length, series: s.length }
}

export async function normalizeWorld(db: Db, worldId: string): Promise<NormalizeCounts> {
  const counts = await normalizeWorldPreview(db, worldId)
  const subs = (await expandWorkspaceFilter(db, worldId)).filter((id) => id !== worldId)
  const now = new Date().toISOString()
  for (const sub of subs) {
    await db
      .update(tasks)
      .set({ workspaceId: worldId, subWorldId: sub, updatedAt: now })
      .where(eq(tasks.workspaceId, sub))
    await db.update(projects).set({ workspaceId: worldId, updatedAt: now }).where(eq(projects.workspaceId, sub))
    await db.update(meetings).set({ workspaceId: worldId, updatedAt: now }).where(eq(meetings.workspaceId, sub))
    await db.update(meetingSeries).set({ workspaceId: worldId, updatedAt: now }).where(eq(meetingSeries.workspaceId, sub))
  }
  // Tasks that already live in a Notion page are synced by definition.
  await db
    .update(tasks)
    .set({ syncToNotion: true })
    .where(and(eq(tasks.workspaceId, worldId), isNotNull(tasks.notionPageId)))
  return counts
}
