import { z } from 'zod'
import { router, protectedProcedure } from '../trpc'
import { tasks, meetings, taskPeople, people, taskUpdates, commitments, TASK_STATUSES, workspaceNotionDatabases, workspaces } from '@ak-system/database'
import { eq, inArray, isNull, isNotNull, or, desc } from 'drizzle-orm'
import { TRPCError } from '@trpc/server'
import { expandWorkspaceFilter } from '../services/workspace-scope'
import { assertSameWorld } from '../services/world-scope'
import {
  syncNotionTasks,
  isNotionTasksConfigured,
  type CanonicalStatus,
} from '../services/notion-tasks-sync'
import {
  normalizeTaskScope,
  destinationId,
  pushLocalTaskToNotion,
} from '../services/task-sync-target'
import { resolveTaskOrigin } from '../services/task-origin'
import {
  pushTaskStatus,
  pushTaskProperties,
  pushTaskPeople,
  pushTaskMeeting,
  type WriteBackResult,
  type CreateResult,
  type PeopleRelationResult,
} from '../services/notion-task-writeback'
import { pushMeetingTaskLinks } from '../services/notion-meeting-writeback'
import { ensureSelfPerson, isSelfPersonName } from '../services/self-person'

const priorityEnum = z.enum(['high', 'medium', 'low'])
const statusEnum = z.enum(TASK_STATUSES)

/** `done` is derived from the canonical status so the two never drift apart. */
function doneFromStatus(status: string): boolean {
  return status === 'done' || status === 'cancelled'
}

type TaskRow = typeof tasks.$inferSelect

/**
 * Mirror a status change onto the Notion page the task came from. Manual tasks are a no-op.
 * The local row is already committed, so a Notion outage degrades to a reported reason rather
 * than a failed mutation.
 */
async function syncStatusToNotion(
  task: Pick<TaskRow, 'source' | 'notionPageId' | 'notionAccount' | 'notionDb'>,
  status: string,
): Promise<WriteBackResult | null> {
  if (task.source !== 'notion' || !task.notionPageId) return null
  return pushTaskStatus({
    notionPageId: task.notionPageId,
    notionAccount: task.notionAccount,
    notionDb: task.notionDb,
    status: status as CanonicalStatus,
  })
}

const createInput = z.object({
  title: z.string().min(1),
  meetingId: z.string().nullable().optional(),
  projectId: z.string().nullable().optional(),
  workspaceId: z.string().nullable().optional(),
  subWorldId: z.string().nullable().optional(),
  /** Omitted or false = ARO only; true = also create the page in the destination's Notion board. */
  syncToNotion: z.boolean().optional(),
  assigneeId: z.string().nullable().optional(),
  dueDate: z.string().nullable().optional(),
  done: z.boolean().optional(),
  status: statusEnum.optional(),
  priority: priorityEnum.optional(),
})

const updateInput = z.object({
  id: z.string().min(1),
  title: z.string().min(1).optional(),
  meetingId: z.string().nullable().optional(),
  projectId: z.string().nullable().optional(),
  workspaceId: z.string().nullable().optional(),
  subWorldId: z.string().nullable().optional(),
  syncToNotion: z.boolean().optional(),
  assigneeId: z.string().nullable().optional(),
  dueDate: z.string().nullable().optional(),
  done: z.boolean().optional(),
  status: statusEnum.optional(),
  priority: priorityEnum.optional(),
})

const idInput = z.object({ id: z.string().min(1) })

type Db = Parameters<typeof normalizeTaskScope>[0]

/**
 * Adds the two derived fields every task list needs — where the task came from and its newest
 * progress update — with one query per source instead of one per task.
 */
async function enrichTasks(db: Db, rows: TaskRow[]) {
  if (rows.length === 0) return []
  const [commitmentRows, updateRows, meetingRows, workspaceRows] = await Promise.all([
    db
      .select({
        taskId: commitments.taskId,
        source: commitments.source,
        sourceChatName: commitments.sourceChatName,
        sourceSnippet: commitments.sourceSnippet,
      })
      .from(commitments)
      .where(isNotNull(commitments.taskId)),
    db
      .select({ taskId: taskUpdates.taskId, body: taskUpdates.body, createdAt: taskUpdates.createdAt })
      .from(taskUpdates)
      .orderBy(desc(taskUpdates.createdAt)),
    db.select({ id: meetings.id, title: meetings.title }).from(meetings),
    db.select({ id: workspaces.id, name: workspaces.name }).from(workspaces),
  ])
  const commitmentByTask = new Map<string, (typeof commitmentRows)[number]>()
  for (const c of commitmentRows) if (c.taskId && !commitmentByTask.has(c.taskId)) commitmentByTask.set(c.taskId, c)
  const lastUpdate = new Map<string, { body: string; createdAt: string }>()
  const updateCount = new Map<string, number>()
  for (const u of updateRows) {
    if (!lastUpdate.has(u.taskId)) lastUpdate.set(u.taskId, { body: u.body, createdAt: u.createdAt })
    updateCount.set(u.taskId, (updateCount.get(u.taskId) ?? 0) + 1)
  }
  const meetingTitle = new Map(meetingRows.map((m) => [m.id, m.title]))
  const workspaceName = new Map(workspaceRows.map((w) => [w.id, w.name]))
  return rows.map((t) => ({
    ...t,
    origin: resolveTaskOrigin(
      {
        source: t.source,
        meetingId: t.meetingId,
        notionDb: t.notionDb,
        subWorldName: t.subWorldId ? workspaceName.get(t.subWorldId) ?? null : null,
      },
      commitmentByTask.get(t.id),
      t.meetingId ? meetingTitle.get(t.meetingId) ?? null : null,
    ),
    lastUpdate: lastUpdate.get(t.id) ?? null,
    updateCount: updateCount.get(t.id) ?? 0,
  }))
}

export const tasksRouter = router({
  list: protectedProcedure
    .input(z.object({ workspaceId: z.string().optional() }).optional())
    .query(async ({ ctx, input }) => {
      let rows: TaskRow[]
      if (input?.workspaceId) {
        const ids = await expandWorkspaceFilter(ctx.db, input.workspaceId)
        rows = await ctx.db
          .select()
          .from(tasks)
          // A sub-world filter matches the tag, since tasks now belong to the world itself.
          .where(or(inArray(tasks.workspaceId, ids), inArray(tasks.subWorldId, ids), isNull(tasks.workspaceId)))
          .orderBy(tasks.createdAt)
      } else {
        rows = await ctx.db.select().from(tasks).orderBy(tasks.createdAt)
      }
      return enrichTasks(ctx.db, rows)
    }),

  listByMeeting: protectedProcedure.input(z.object({ meetingId: z.string() })).query(async ({ ctx, input }) => {
    return enrichTasks(ctx.db, await ctx.db.select().from(tasks).where(eq(tasks.meetingId, input.meetingId)))
  }),

  listByProject: protectedProcedure.input(z.object({ projectId: z.string() })).query(async ({ ctx, input }) => {
    return enrichTasks(ctx.db, await ctx.db.select().from(tasks).where(eq(tasks.projectId, input.projectId)))
  }),

  listByWorkspace: protectedProcedure.input(z.object({ workspaceId: z.string() })).query(async ({ ctx, input }) => {
    const ids = await expandWorkspaceFilter(ctx.db, input.workspaceId)
    return enrichTasks(ctx.db, await ctx.db.select().from(tasks).where(or(inArray(tasks.workspaceId, ids), inArray(tasks.subWorldId, ids))))
  }),

  getById: protectedProcedure.input(idInput).query(async ({ ctx, input }) => {
    const [row] = await ctx.db.select().from(tasks).where(eq(tasks.id, input.id))
    if (!row) return null
    return (await enrichTasks(ctx.db, [row]))[0] ?? null
  }),

  create: protectedProcedure.input(createInput).mutation(async ({ ctx, input }) => {
    // Quick-add makes same-millisecond creates realistic, so keep ids collision-safe.
    const id = 't' + Date.now() + Math.random().toString(36).slice(2, 7)
    const now = new Date().toISOString()
    let projectId = input.projectId ?? null
    if (input.meetingId && projectId === null) {
      const [meeting] = await ctx.db.select().from(meetings).where(eq(meetings.id, input.meetingId))
      if (meeting?.projectId) projectId = meeting.projectId
    }
    await assertSameWorld(ctx.db, { projectId, workspaceId: input.workspaceId ?? null, meetingId: input.meetingId ?? null }, 'המשימה')
    const status = input.status ?? (input.done ? 'done' : 'not_started')
    // Tasks opened through the app belong to the owner unless he says otherwise.
    // An omitted key means "not specified" and gets the default; an explicit
    // `null` is the user picking "ללא אחראי" and is left alone.
    const assigneeId =
      input.assigneeId === undefined ? (await ensureSelfPerson(ctx.db)).id : input.assigneeId
    const scope = await normalizeTaskScope(ctx.db, { workspaceId: input.workspaceId, subWorldId: input.subWorldId })
    await ctx.db.insert(tasks).values({
      id,
      title: input.title,
      meetingId: input.meetingId ?? null,
      projectId,
      workspaceId: scope.workspaceId,
      subWorldId: scope.subWorldId,
      assigneeId,
      dueDate: input.dueDate ?? null,
      done: doneFromStatus(status),
      status,
      priority: input.priority ?? 'medium',
      createdAt: now,
      updatedAt: now,
    })
    let [row] = await ctx.db.select().from(tasks).where(eq(tasks.id, id))

    // Best-effort push into the Notion database of the task's sub-world (else its world). Only when
    // the sync switch is on — an omitted switch means "the destination's default". The local row is
    // already committed and never rolled back: a failed push leaves an ordinary local task.
    let notionSync: CreateResult | null = null
    const destination = destinationId(scope)
    // Local first: a task goes to Notion only when the caller asked for it explicitly.
    const wantsSync = input.syncToNotion === true
    if (wantsSync && destination && row) {
      notionSync = await pushLocalTaskToNotion(ctx.db, row, destination)
      if (notionSync?.ok) {
        ;[row] = await ctx.db.select().from(tasks).where(eq(tasks.id, id))
      }
    }

    return { ...row!, notionSync }
  }),

  update: protectedProcedure.input(updateInput).mutation(async ({ ctx, input }) => {
    const { id, ...rest } = input
    
    // Read old row for change detection
    const [oldRow] = await ctx.db.select().from(tasks).where(eq(tasks.id, id))
    
    // World / sub-world: re-normalize only when the caller touched either one.
    let scopeUpdate: { workspaceId: string | null; subWorldId: string | null } | null = null
    if (oldRow && (rest.workspaceId !== undefined || rest.subWorldId !== undefined)) {
      // A task already living in Notion keeps its board: moving a page between databases is out of scope.
      if (oldRow.source === 'notion' && oldRow.notionPageId && rest.subWorldId !== undefined && rest.subWorldId !== oldRow.subWorldId) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'משימה שכבר ב-Notion נשארת בלוח שלה' })
      }
      scopeUpdate = await normalizeTaskScope(ctx.db, {
        workspaceId: rest.workspaceId !== undefined ? rest.workspaceId : oldRow.workspaceId,
        // Changing the world alone drops a sub-world that no longer belongs to it.
        subWorldId: rest.subWorldId !== undefined ? rest.subWorldId : rest.workspaceId !== undefined && rest.workspaceId !== oldRow.workspaceId ? null : oldRow.subWorldId,
      })
    }
    const nextProject = rest.projectId !== undefined ? rest.projectId : oldRow?.projectId
    const nextWorkspace = scopeUpdate ? scopeUpdate.workspaceId : oldRow?.workspaceId
    if (nextProject && (rest.projectId !== undefined || rest.workspaceId !== undefined)) {
      await assertSameWorld(ctx.db, { projectId: nextProject, workspaceId: nextWorkspace ?? null, taskId: nextWorkspace ? null : id }, 'המשימה')
    }
    const updates: Partial<typeof tasks.$inferInsert> = { updatedAt: new Date().toISOString() }
    if (rest.title !== undefined) updates.title = rest.title
    if (rest.meetingId !== undefined) updates.meetingId = rest.meetingId
    if (rest.projectId !== undefined) updates.projectId = rest.projectId
    if (scopeUpdate) {
      updates.workspaceId = scopeUpdate.workspaceId
      updates.subWorldId = scopeUpdate.subWorldId
    }
    if (rest.assigneeId !== undefined) updates.assigneeId = rest.assigneeId
    if (rest.dueDate !== undefined) updates.dueDate = rest.dueDate
    if (rest.done !== undefined) updates.done = rest.done
    // Status wins when present and keeps `done` in lockstep.
    if (rest.status !== undefined) {
      updates.status = rest.status
      updates.done = doneFromStatus(rest.status)
    }
    if (rest.priority !== undefined) updates.priority = rest.priority
    await ctx.db.update(tasks).set(updates).where(eq(tasks.id, id))
    const [row] = await ctx.db.select().from(tasks).where(eq(tasks.id, id))
    if (!row) return null

    // Turning the sync switch on for a local task creates its Notion page.
    let createdInNotion: CreateResult | null = null
    if (rest.syncToNotion === true && oldRow && !oldRow.notionPageId) {
      const dest = destinationId({ workspaceId: row.workspaceId, subWorldId: row.subWorldId })
      if (dest) createdInNotion = await pushLocalTaskToNotion(ctx.db, row, dest)
      if (createdInNotion?.ok) {
        const [fresh] = await ctx.db.select().from(tasks).where(eq(tasks.id, id))
        if (fresh) Object.assign(row, fresh)
      }
    }

    // Write back changed fields to Notion
    let notionSync: WriteBackResult | null = null
    if (row.source === 'notion' && row.notionPageId && oldRow && !createdInNotion?.ok) {
      const changedFields: Parameters<typeof pushTaskProperties>[0] = {
        notionPageId: row.notionPageId,
        notionAccount: row.notionAccount,
        notionDb: row.notionDb,
      }
      let hasChanges = false
      
      if (rest.title !== undefined && rest.title !== oldRow.title) {
        changedFields.title = rest.title
        hasChanges = true
      }
      if (rest.priority !== undefined && rest.priority !== oldRow.priority) {
        changedFields.priority = rest.priority
        hasChanges = true
      }
      if (rest.dueDate !== undefined && rest.dueDate !== oldRow.dueDate) {
        changedFields.dueDate = rest.dueDate
        hasChanges = true
      }
      if (rest.status !== undefined && rest.status !== oldRow.status) {
        changedFields.status = rest.status as CanonicalStatus
        hasChanges = true
      }
      
      if (hasChanges) {
        notionSync = await pushTaskProperties(changedFields)
        if (notionSync?.ok && notionSync.label) {
          await ctx.db
            .update(tasks)
            .set({ notionStatusRaw: notionSync.label })
            .where(eq(tasks.id, id))
          row.notionStatusRaw = notionSync.label
        }
      }
      
      // Meeting link changed: write to both Notion relations (task.Meeting + meeting.Tasks)
      if (rest.meetingId !== undefined && rest.meetingId !== oldRow.meetingId) {
        // Get new meeting's notionPageId
        let newMeetingNotionPageId: string | null = null
        if (rest.meetingId) {
          const [meeting] = await ctx.db
            .select({ notionPageId: meetings.notionPageId })
            .from(meetings)
            .where(eq(meetings.id, rest.meetingId))
          newMeetingNotionPageId = meeting?.notionPageId ?? null
        }
        
        // Get old meeting's notionPageId
        let oldMeetingNotionPageId: string | null = null
        if (oldRow.meetingId) {
          const [oldMeeting] = await ctx.db
            .select({ notionPageId: meetings.notionPageId })
            .from(meetings)
            .where(eq(meetings.id, oldRow.meetingId))
          oldMeetingNotionPageId = oldMeeting?.notionPageId ?? null
        }
        
        // Push task → meeting relation
        if (newMeetingNotionPageId || rest.meetingId === null) {
          const meetingSync = await pushTaskMeeting({
            notionPageId: row.notionPageId,
            notionAccount: row.notionAccount,
            notionDb: row.notionDb,
            meetingNotionPageId: newMeetingNotionPageId,
          })
          // Don't overwrite the main notionSync result, but log failures
          if (!meetingSync.ok && meetingSync.reason !== 'no-meeting-relation') {
            console.warn(`[tasks.update] Meeting writeback failed for task ${id}:`, meetingSync)
          }
        }
        
        // Update meeting Tasks relations: remove from old, add to new
        if (oldMeetingNotionPageId) {
          const removeSync = await pushMeetingTaskLinks({
            meetingNotionPageId: oldMeetingNotionPageId,
            taskNotionPageId: row.notionPageId,
            action: 'remove',
          })
          if (!removeSync.ok && removeSync.reason !== 'no-tasks-relation') {
            console.warn(`[tasks.update] Old meeting Tasks removal failed:`, removeSync)
          }
        }
        if (newMeetingNotionPageId) {
          const addSync = await pushMeetingTaskLinks({
            meetingNotionPageId: newMeetingNotionPageId,
            taskNotionPageId: row.notionPageId,
            action: 'add',
          })
          if (!addSync.ok && addSync.reason !== 'no-tasks-relation') {
            console.warn(`[tasks.update] New meeting Tasks addition failed:`, addSync)
          }
        }
      }
    }
    
    return { ...row, notionSync: createdInNotion ?? notionSync }
  }),

  listUpdates: protectedProcedure.input(z.object({ taskId: z.string().min(1) })).query(async ({ ctx, input }) => {
    return ctx.db
      .select()
      .from(taskUpdates)
      .where(eq(taskUpdates.taskId, input.taskId))
      .orderBy(desc(taskUpdates.createdAt))
  }),

  addUpdate: protectedProcedure
    .input(z.object({ taskId: z.string().min(1), body: z.string().trim().min(1).max(4000) }))
    .mutation(async ({ ctx, input }) => {
      const [task] = await ctx.db.select({ id: tasks.id }).from(tasks).where(eq(tasks.id, input.taskId))
      if (!task) throw new TRPCError({ code: 'NOT_FOUND', message: 'המשימה לא נמצאה' })
      const now = new Date().toISOString()
      const id = 'tu' + Date.now() + Math.random().toString(36).slice(2, 7)
      await ctx.db.insert(taskUpdates).values({ id, taskId: input.taskId, body: input.body, createdAt: now, updatedAt: now })
      // A fresh update counts as activity on the task.
      await ctx.db.update(tasks).set({ updatedAt: now }).where(eq(tasks.id, input.taskId))
      const [row] = await ctx.db.select().from(taskUpdates).where(eq(taskUpdates.id, id))
      return row!
    }),

  editUpdate: protectedProcedure
    .input(z.object({ id: z.string().min(1), body: z.string().trim().min(1).max(4000) }))
    .mutation(async ({ ctx, input }) => {
      await ctx.db
        .update(taskUpdates)
        .set({ body: input.body, updatedAt: new Date().toISOString() })
        .where(eq(taskUpdates.id, input.id))
      const [row] = await ctx.db.select().from(taskUpdates).where(eq(taskUpdates.id, input.id))
      return row ?? null
    }),

  deleteUpdate: protectedProcedure.input(idInput).mutation(async ({ ctx, input }) => {
    await ctx.db.delete(taskUpdates).where(eq(taskUpdates.id, input.id))
    return { ok: true }
  }),

  toggleDone: protectedProcedure.input(idInput).mutation(async ({ ctx, input }) => {
    const [task] = await ctx.db.select().from(tasks).where(eq(tasks.id, input.id))
    if (!task) return null
    const done = !task.done
    const status = done ? 'done' : 'not_started'
    await ctx.db
      .update(tasks)
      .set({ done, status, updatedAt: new Date().toISOString() })
      .where(eq(tasks.id, input.id))

    const notionSync = await syncStatusToNotion(task, status)
    let notionStatusRaw = task.notionStatusRaw
    if (notionSync?.ok) {
      notionStatusRaw = notionSync.label
      await ctx.db
        .update(tasks)
        .set({ notionStatusRaw })
        .where(eq(tasks.id, input.id))
    }
    return { ...task, done, status, notionStatusRaw, notionSync }
  }),

  delete: protectedProcedure.input(idInput).mutation(async ({ ctx, input }) => {
    await ctx.db.delete(tasks).where(eq(tasks.id, input.id))
    return { ok: true }
  }),

  getTaskPeople: protectedProcedure.input(idInput).query(async ({ ctx, input }) => {
    const rows = await ctx.db
      .select({ personId: taskPeople.personId, name: people.name })
      .from(taskPeople)
      .innerJoin(people, eq(taskPeople.personId, people.id))
      .where(eq(taskPeople.taskId, input.id))
    return rows.filter((row) => !isSelfPersonName(row.name)).map((row) => row.personId)
  }),

  getTaskPeopleWithNames: protectedProcedure.input(idInput).query(async ({ ctx, input }) => {
    const rows = await ctx.db
      .select({ personId: taskPeople.personId, name: people.name })
      .from(taskPeople)
      .innerJoin(people, eq(taskPeople.personId, people.id))
      .where(eq(taskPeople.taskId, input.id))
    return rows.map(r => ({ id: r.personId, name: r.name }))
  }),

  setTaskPeople: protectedProcedure
    .input(z.object({ taskId: z.string().min(1), personIds: z.array(z.string().min(1)) }))
    .mutation(async ({ ctx, input }) => {
      const linked = input.personIds.length
        ? await ctx.db
            .select({ id: people.id, name: people.name })
            .from(people)
            .where(inArray(people.id, input.personIds))
        : []
      const kept = linked.filter((row) => !isSelfPersonName(row.name))
      const personIds = kept.map((row) => row.id)
      await ctx.db.delete(taskPeople).where(eq(taskPeople.taskId, input.taskId))
      for (const personId of personIds) {
        await ctx.db.insert(taskPeople).values({ taskId: input.taskId, personId })
      }

      // The clients call this right after `create`, so this is also the moment a brand-new task's
      // people reach Notion — `create` itself never sees them.
      const [task] = await ctx.db
        .select({
          notionPageId: tasks.notionPageId,
          notionAccount: tasks.notionAccount,
          notionDb: tasks.notionDb,
        })
        .from(tasks)
        .where(eq(tasks.id, input.taskId))

      let notionSync: PeopleRelationResult | null = null
      if (task?.notionPageId) {
        const names = kept.map((row) => row.name)
        notionSync = await pushTaskPeople({
          notionPageId: task.notionPageId,
          notionAccount: task.notionAccount,
          notionDb: task.notionDb,
          personNames: names,
        })
      }

      return { ok: true, notionSync }
    }),

  /** האם מוגדר בסיס נתונים של משימות ב-Notion (לכפתור סנכרון) */
  notionConfigured: protectedProcedure.query(async ({ ctx }) => {
    if (isNotionTasksConfigured()) return { configured: true }
    const links = await ctx.db
      .select({ accountLabel: workspaceNotionDatabases.accountLabel })
      .from(workspaceNotionDatabases)
    return { configured: links.some((l) => !!l.accountLabel?.trim()) }
  }),

  /** סנכרון משימות + אנשים מ-Notion אל בסיס הנתונים (חלון 60 יום כברירת מחדל) */
  syncFromNotion: protectedProcedure
    .input(
      z
        .object({
          windowDays: z.number().int().min(1).max(365).default(60),
          dryRun: z.boolean().default(false),
        })
        .default({ windowDays: 60, dryRun: false }),
    )
    .mutation(async ({ ctx, input }) => {
      return syncNotionTasks({ windowDays: input.windowDays, dryRun: input.dryRun }, ctx.db)
    }),
})
