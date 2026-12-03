/**
 * What the Harness and Hugo should know about a task beyond its title: the world it belongs to,
 * its Notion board and whether it lives in Notion, where it came from, and the newest progress
 * update. One batched read, so callers can attach it to any list of task ids.
 * Spec: docs/specs/world-membership-vs-notion-target.md (Hugo / Harness)
 */
import { commitments, meetings, taskUpdates, tasks, type getDb } from '@ak-system/database'
import { desc, inArray } from 'drizzle-orm'
import { loadWorldMap, worldOf } from './world-scope'
import { resolveTaskOrigin } from './task-origin'

type Db = ReturnType<typeof getDb>

export interface TaskHarnessFields {
  world: string | null
  /** The board/sub-world tag, e.g. "Management". Null when the task has none. */
  subWorld: string | null
  /** True when the task is a Notion page; false when it exists only in ARO. */
  inNotion: boolean
  origin: string
  /** Newest progress update, e.g. "דיברתי עם דני והוא יעבוד על זה". */
  lastUpdate: { body: string; at: string } | null
}

const CHUNK = 200

export async function taskHarnessFields(db: Db, taskIds: string[]): Promise<Map<string, TaskHarnessFields>> {
  const out = new Map<string, TaskHarnessFields>()
  const ids = [...new Set(taskIds)]
  if (ids.length === 0) return out
  const map = await loadWorldMap(db)
  for (let i = 0; i < ids.length; i += CHUNK) {
    const chunk = ids.slice(i, i + CHUNK)
    const rows = await db
      .select({
        id: tasks.id,
        workspaceId: tasks.workspaceId,
        subWorldId: tasks.subWorldId,
        source: tasks.source,
        notionPageId: tasks.notionPageId,
        meetingId: tasks.meetingId,
        notionDb: tasks.notionDb,
      })
      .from(tasks)
      .where(inArray(tasks.id, chunk))
    const meetingIds = [...new Set(rows.map((r) => r.meetingId).filter((m): m is string => !!m))]
    const [updates, commitmentRows, meetingRows] = await Promise.all([
      db
        .select({ taskId: taskUpdates.taskId, body: taskUpdates.body, createdAt: taskUpdates.createdAt })
        .from(taskUpdates)
        .where(inArray(taskUpdates.taskId, chunk))
        .orderBy(desc(taskUpdates.createdAt)),
      db
        .select({
          taskId: commitments.taskId,
          source: commitments.source,
          sourceChatName: commitments.sourceChatName,
          sourceSnippet: commitments.sourceSnippet,
        })
        .from(commitments)
        .where(inArray(commitments.taskId, chunk)),
      meetingIds.length
        ? db.select({ id: meetings.id, title: meetings.title }).from(meetings).where(inArray(meetings.id, meetingIds))
        : Promise.resolve([] as Array<{ id: string; title: string }>),
    ])
    const lastUpdate = new Map<string, { body: string; at: string }>()
    for (const u of updates) if (!lastUpdate.has(u.taskId)) lastUpdate.set(u.taskId, { body: u.body, at: u.createdAt })
    const commitmentByTask = new Map<string, (typeof commitmentRows)[number]>()
    for (const c of commitmentRows) if (c.taskId && !commitmentByTask.has(c.taskId)) commitmentByTask.set(c.taskId, c)
    const meetingTitle = new Map(meetingRows.map((m) => [m.id, m.title]))

    for (const r of rows) {
      const world = worldOf(map, r.workspaceId)
      out.set(r.id, {
        world: world ? map.names.get(world) ?? null : null,
        subWorld: r.subWorldId ? map.names.get(r.subWorldId) ?? null : null,
        inNotion: !!r.notionPageId,
        origin: resolveTaskOrigin(
          { source: r.source, meetingId: r.meetingId, notionDb: r.notionDb, subWorldName: r.subWorldId ? map.names.get(r.subWorldId) ?? null : null },
          commitmentByTask.get(r.id),
          r.meetingId ? meetingTitle.get(r.meetingId) ?? null : null,
        ).label,
        lastUpdate: lastUpdate.get(r.id) ?? null,
      })
    }
  }
  return out
}
