/**
 * Membership vs. Notion destination for tasks.
 * A task belongs to a world (`workspaceId`, never a sub-world). A sub-world (`subWorldId`) is an
 * optional tag that also names the Notion database bucket the task goes to when `syncToNotion`
 * is on. Spec: docs/specs/world-membership-vs-notion-target.md
 */
import { TRPCError } from '@trpc/server'
import { eq } from 'drizzle-orm'
import { meetings, people, tasks, workspaceNotionDatabases, workspaces, type getDb } from '@ak-system/database'
import { resolveWorkspaceNotionTarget, type CanonicalStatus } from './notion-tasks-sync'
import { createNotionTask, pushTaskMeeting, type CreateResult } from './notion-task-writeback'
import { pushMeetingTaskLinks } from './notion-meeting-writeback'

type Db = ReturnType<typeof getDb>

export interface TaskScope {
  /** Always a world id (or null). */
  workspaceId: string | null
  /** A sub-world of that world, or null. */
  subWorldId: string | null
}

/**
 * Turns whatever a client sent into a valid (world, sub-world) pair.
 * A sub-world passed as `workspaceId` (older clients, mobile) is lifted: its parent becomes the
 * world and it becomes the sub-world, so nothing breaks while pickers are being migrated.
 */
export async function normalizeTaskScope(
  db: Db,
  input: { workspaceId?: string | null; subWorldId?: string | null },
): Promise<TaskScope> {
  let world: string | null = input.workspaceId ?? null
  let sub: string | null = input.subWorldId ?? null

  if (world) {
    const [row] = await db.select().from(workspaces).where(eq(workspaces.id, world))
    if (!row) throw new TRPCError({ code: 'BAD_REQUEST', message: 'העולם לא נמצא' })
    if (row.parentId) {
      sub = sub ?? row.id
      world = row.parentId
    }
  }

  if (sub) {
    const [subRow] = await db.select().from(workspaces).where(eq(workspaces.id, sub))
    if (!subRow || !subRow.parentId) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: 'תת-העולם לא נמצא' })
    }
    // A sub-world with no world picked implies its own world.
    world = world ?? subRow.parentId
    if (subRow.parentId !== world) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: 'תת-העולם לא שייך לעולם שנבחר' })
    }
  }
  return { workspaceId: world, subWorldId: sub }
}

/** The workspace row whose Notion databases receive the task: its sub-world, else the world itself. */
export function destinationId(scope: TaskScope): string | null {
  return scope.subWorldId ?? scope.workspaceId
}

export async function hasNotionDatabase(db: Db, workspaceId: string): Promise<boolean> {
  const rows = await db
    .select({ id: workspaceNotionDatabases.id })
    .from(workspaceNotionDatabases)
    .where(eq(workspaceNotionDatabases.workspaceId, workspaceId))
    .limit(1)
  return rows.length > 0
}

/** Whether a new task tagged with this destination should start with sync on. */
export async function pushDefaultFor(db: Db, workspaceId: string | null): Promise<boolean> {
  if (!workspaceId) return false
  const [row] = await db.select({ pushDefault: workspaces.pushDefault }).from(workspaces).where(eq(workspaces.id, workspaceId))
  return Boolean(row?.pushDefault) && (await hasNotionDatabase(db, workspaceId))
}

/**
 * Creates the Notion page for an existing local task and attaches it. Best-effort: the local row
 * is never rolled back, and a failure leaves it exactly as it was (still local, sync off).
 * Returns null when the destination has no usable Notion database.
 */
export async function pushLocalTaskToNotion(
  db: Db,
  task: typeof tasks.$inferSelect,
  destination: string,
): Promise<CreateResult | null> {
  const target = await resolveWorkspaceNotionTarget(destination)
  if (!target) return null

  // The assignee keeps the page visible in Notion's filtered views and stops the next pull from
  // pruning it, so it travels with the page from the start.
  let assignee: { name: string; email: string | null } | null = null
  if (task.assigneeId) {
    const [person] = await db
      .select({ name: people.name, email: people.email })
      .from(people)
      .where(eq(people.id, task.assigneeId))
    if (person) assignee = { name: person.name, email: person.email }
  }

  const result = await createNotionTask({
    target,
    title: task.title,
    dueDate: task.dueDate ?? null,
    status: task.status as CanonicalStatus,
    priority: (task.priority as 'high' | 'medium' | 'low') ?? 'medium',
    assignee,
  })
  if (!result.ok) return result

  await db
    .update(tasks)
    .set({
      source: 'notion',
      syncToNotion: true,
      notionPageId: result.pageId,
      notionAccount: result.accountLabel,
      notionDb: result.name,
      notionStatusRaw: result.label,
      updatedAt: new Date().toISOString(),
    })
    .where(eq(tasks.id, task.id))

  // A task opened from a meeting also joins that meeting's Notion relations.
  if (task.meetingId) {
    const [meeting] = await db
      .select({ notionPageId: meetings.notionPageId })
      .from(meetings)
      .where(eq(meetings.id, task.meetingId))
    const meetingNotionPageId = meeting?.notionPageId ?? null
    if (meetingNotionPageId) {
      const meetingSync = await pushTaskMeeting({
        notionPageId: result.pageId,
        notionAccount: result.accountLabel,
        notionDb: result.name,
        meetingNotionPageId,
      })
      if (!meetingSync.ok && meetingSync.reason !== 'no-meeting-relation') {
        console.warn(`[task-sync] Meeting writeback failed for task ${task.id}:`, meetingSync)
      }
      const linkSync = await pushMeetingTaskLinks({
        meetingNotionPageId,
        taskNotionPageId: result.pageId,
        action: 'add',
      })
      if (!linkSync.ok && linkSync.reason !== 'no-tasks-relation') {
        console.warn(`[task-sync] Meeting Tasks relation writeback failed:`, linkSync)
      }
    }
  }
  return result
}
