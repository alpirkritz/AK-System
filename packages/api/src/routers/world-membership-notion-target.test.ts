/**
 * Membership vs. Notion target: a task belongs to a world; a sub-world is a Notion board;
 * `syncToNotion` decides whether it is pushed. Spec: docs/specs/world-membership-vs-notion-target.md
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import { commitments, taskUpdates, tasks, workspaceNotionDatabases } from '@ak-system/database'
import { createTestCaller, getTestDb, resetDb } from '../test-utils'
import { resolveTaskOrigin } from '../services/task-origin'

const createNotionTask = vi.hoisted(() => vi.fn())
const linkedWorkspaces = vi.hoisted(() => new Set<string>())

vi.mock('../services/notion-task-writeback', async (orig) => ({
  ...(await orig<typeof import('../services/notion-task-writeback')>()),
  createNotionTask,
}))
vi.mock('../services/notion-tasks-sync', async (orig) => ({
  ...(await orig<typeof import('../services/notion-tasks-sync')>()),
  resolveWorkspaceNotionTarget: vi.fn(async (workspaceId: string) =>
    linkedWorkspaces.has(workspaceId)
      ? { token: 't', databaseId: `db-${workspaceId}`, accountLabel: 'acc', name: `board-${workspaceId}` }
      : null,
  ),
}))

async function linkDatabase(workspaceId: string) {
  await getTestDb().insert(workspaceNotionDatabases).values({
    id: `wnd-${workspaceId}`,
    workspaceId,
    notionDatabaseId: `db-${workspaceId}`,
    notionDatabaseName: `board-${workspaceId}`,
    createdAt: new Date().toISOString(),
  })
  linkedWorkspaces.add(workspaceId)
}

/** DAZ (world) with Management and Engineering sub-worlds, both linked to a Notion database. */
async function seedDaz() {
  const caller = await createTestCaller()
  const daz = (await caller.workspaces.create({ name: 'DAZ' }))!
  const mgmt = (await caller.workspaces.create({ name: 'DAZ - Management', parentId: daz.id }))!
  const eng = (await caller.workspaces.create({ name: 'DAZ - Engineering', parentId: daz.id }))!
  await linkDatabase(mgmt.id)
  await linkDatabase(eng.id)
  return { caller, daz, mgmt, eng }
}

beforeEach(async () => {
  await resetDb()
  linkedWorkspaces.clear()
  createNotionTask.mockReset()
  createNotionTask.mockImplementation(async ({ target }: { target: { accountLabel: string; name: string } }) => ({
    ok: true,
    pageId: 'page-1',
    accountLabel: target.accountLabel,
    name: target.name,
    label: 'Not started',
  }))
})

describe('tasks.create — world, sub-world and the sync switch', () => {
  it('keeps the sub-world tag but does not push when the switch is off', async () => {
    const { caller, daz, mgmt } = await seedDaz()

    const task = await caller.tasks.create({
      title: 'רק אצלי',
      workspaceId: daz.id,
      subWorldId: mgmt.id,
      syncToNotion: false,
    })

    expect(createNotionTask).not.toHaveBeenCalled()
    expect(task.notionSync).toBeNull()
    expect(task.workspaceId).toBe(daz.id)
    expect(task.subWorldId).toBe(mgmt.id)
    expect(task.syncToNotion).toBe(false)
    expect(task.source).toBe('manual')
  })

  it('pushes to the sub-world database when the switch is on', async () => {
    const { caller, daz, mgmt } = await seedDaz()

    const task = await caller.tasks.create({
      title: 'לנושן',
      workspaceId: daz.id,
      subWorldId: mgmt.id,
      syncToNotion: true,
    })

    expect(createNotionTask).toHaveBeenCalledTimes(1)
    expect(createNotionTask.mock.calls[0][0].target.databaseId).toBe(`db-${mgmt.id}`)
    expect(task.workspaceId).toBe(daz.id)
    expect(task.subWorldId).toBe(mgmt.id)
    expect(task.syncToNotion).toBe(true)
    expect(task.source).toBe('notion')
    expect(task.notionPageId).toBe('page-1')
  })

  it('an omitted switch never pushes, whatever the destination default says; only an explicit true does', async () => {
    const { caller, daz, mgmt, eng } = await seedDaz()
    await caller.workspaces.update({ id: mgmt.id, pushDefault: true })

    const omitted = await caller.tasks.create({ title: 'בלי מתג', workspaceId: daz.id, subWorldId: mgmt.id })
    const explicit = await caller.tasks.create({ title: 'במפורש', workspaceId: daz.id, subWorldId: eng.id, syncToNotion: true })

    expect(omitted.syncToNotion).toBe(false)
    expect(explicit.syncToNotion).toBe(true)
    expect(createNotionTask).toHaveBeenCalledTimes(1)
  })

  it('a failed push leaves an ordinary local task', async () => {
    const { caller, daz, mgmt } = await seedDaz()
    createNotionTask.mockResolvedValueOnce({ ok: false, reason: 'api' })

    const task = await caller.tasks.create({ title: 'נכשל', workspaceId: daz.id, subWorldId: mgmt.id, syncToNotion: true })

    expect(task.notionSync).toMatchObject({ ok: false })
    expect(task.syncToNotion).toBe(false)
    expect(task.source).toBe('manual')
    expect(task.notionPageId).toBeNull()
    expect(task.subWorldId).toBe(mgmt.id)
  })

  it('lifts a sub-world sent as workspaceId so older clients keep working', async () => {
    const { caller, daz, mgmt } = await seedDaz()

    const task = await caller.tasks.create({ title: 'מובייל', workspaceId: mgmt.id, syncToNotion: false })

    expect(task.workspaceId).toBe(daz.id)
    expect(task.subWorldId).toBe(mgmt.id)
  })

  it('rejects a sub-world that does not belong to the chosen world', async () => {
    const { caller, mgmt } = await seedDaz()
    const other = (await caller.workspaces.create({ name: 'Dragontail' }))!

    await expect(
      caller.tasks.create({ title: 'שגוי', workspaceId: other.id, subWorldId: mgmt.id }),
    ).rejects.toThrow('תת-העולם לא שייך')
  })

  it('never calls Notion for a world with no linked database', async () => {
    const caller = await createTestCaller()
    const personal = (await caller.workspaces.create({ name: 'פרטי' }))!

    const task = await caller.tasks.create({ title: 'פרטי', workspaceId: personal.id, syncToNotion: true })

    expect(createNotionTask).not.toHaveBeenCalled()
    expect(task.notionSync).toBeNull()
    expect(task.syncToNotion).toBe(false)
  })
})

describe('tasks.update — switch and board', () => {
  it('turning the switch on pushes a local task', async () => {
    const { caller, daz, eng } = await seedDaz()
    const task = await caller.tasks.create({ title: 'מקומית', workspaceId: daz.id, subWorldId: eng.id, syncToNotion: false })
    expect(createNotionTask).not.toHaveBeenCalled()

    const updated = await caller.tasks.update({ id: task.id, syncToNotion: true })

    expect(createNotionTask).toHaveBeenCalledTimes(1)
    expect(updated?.syncToNotion).toBe(true)
    expect(updated?.notionPageId).toBe('page-1')
  })

  it('a task already in Notion cannot change its board', async () => {
    const { caller, daz, mgmt, eng } = await seedDaz()
    const task = await caller.tasks.create({ title: 'בנושן', workspaceId: daz.id, subWorldId: mgmt.id, syncToNotion: true })

    await expect(caller.tasks.update({ id: task.id, subWorldId: eng.id })).rejects.toThrow('נשארת בלוח שלה')
  })

  it('changing the world drops a sub-world that no longer belongs to it', async () => {
    const { caller, daz, mgmt } = await seedDaz()
    const other = (await caller.workspaces.create({ name: 'Dragontail' }))!
    const task = await caller.tasks.create({ title: 'מעבר', workspaceId: daz.id, subWorldId: mgmt.id, syncToNotion: false })

    const moved = await caller.tasks.update({ id: task.id, workspaceId: other.id })

    expect(moved?.workspaceId).toBe(other.id)
    expect(moved?.subWorldId).toBeNull()
  })
})

describe('workspaces — push default and normalize', () => {
  it('allows one default destination per world', async () => {
    const { caller, mgmt, eng } = await seedDaz()
    await caller.workspaces.update({ id: mgmt.id, pushDefault: true })
    await caller.workspaces.update({ id: eng.id, pushDefault: true })

    const rows = await caller.workspaces.list()
    expect(rows.find((w) => w.id === mgmt.id)?.pushDefault).toBe(false)
    expect(rows.find((w) => w.id === eng.id)?.pushDefault).toBe(true)
  })

  it('refuses a default on a workspace with no Notion database', async () => {
    const caller = await createTestCaller()
    const personal = (await caller.workspaces.create({ name: 'פרטי' }))!

    await expect(caller.workspaces.update({ id: personal.id, pushDefault: true })).rejects.toThrow('אין ל-')
  })

  it('lists the destinations of a world', async () => {
    const { caller, daz, mgmt } = await seedDaz()
    await caller.workspaces.update({ id: mgmt.id, pushDefault: true })

    const destinations = await caller.workspaces.destinationsForWorld({ worldId: daz.id })

    expect(destinations.map((d) => d.name)).toEqual(['DAZ - Engineering', 'DAZ - Management'])
    expect(destinations.find((d) => d.id === mgmt.id)?.pushDefault).toBe(true)
  })

  it('normalize lifts items filed under a sub-world and keeps it as the board', async () => {
    const { caller, daz, mgmt } = await seedDaz()
    const db = getTestDb()
    const now = new Date().toISOString()
    await db.insert(tasks).values([
      { id: 'legacy-local', title: 'ישנה', workspaceId: mgmt.id, createdAt: now, updatedAt: now },
      { id: 'legacy-notion', title: 'ישנה מנושן', workspaceId: mgmt.id, source: 'notion', notionPageId: 'p9', createdAt: now, updatedAt: now },
    ])

    const preview = await caller.workspaces.normalizePreview({ worldId: daz.id })
    expect(preview.tasks).toBe(2)
    await caller.workspaces.normalize({ worldId: daz.id })

    const [local] = await db.select().from(tasks).where(eq(tasks.id, 'legacy-local'))
    const [notion] = await db.select().from(tasks).where(eq(tasks.id, 'legacy-notion'))
    expect(local).toMatchObject({ workspaceId: daz.id, subWorldId: mgmt.id, syncToNotion: false })
    expect(notion).toMatchObject({ workspaceId: daz.id, subWorldId: mgmt.id, syncToNotion: true })
    expect((await caller.workspaces.normalizePreview({ worldId: daz.id })).tasks).toBe(0)
  })
})

describe('task progress updates', () => {
  it('keeps a dated log, newest first, and shows the latest on the list', async () => {
    const caller = await createTestCaller()
    const task = await caller.tasks.create({ title: 'מעקב' })

    await caller.tasks.addUpdate({ taskId: task.id, body: 'דיברתי עם דני' })
    await new Promise((r) => setTimeout(r, 5))
    await caller.tasks.addUpdate({ taskId: task.id, body: 'דני יעבוד על זה' })

    const log = await caller.tasks.listUpdates({ taskId: task.id })
    expect(log.map((u) => u.body)).toEqual(['דני יעבוד על זה', 'דיברתי עם דני'])
    const listed = (await caller.tasks.list()).find((t) => t.id === task.id)
    expect(listed?.lastUpdate?.body).toBe('דני יעבוד על זה')
    expect(listed?.updateCount).toBe(2)
  })

  it('counts as activity on the task, and can be edited and deleted', async () => {
    const caller = await createTestCaller()
    const task = await caller.tasks.create({ title: 'פעילות' })
    const db = getTestDb()
    await db.update(tasks).set({ updatedAt: '2020-01-01T00:00:00.000Z' }).where(eq(tasks.id, task.id))

    const update = await caller.tasks.addUpdate({ taskId: task.id, body: 'התקדמות' })
    const [after] = await db.select().from(tasks).where(eq(tasks.id, task.id))
    expect(after.updatedAt > '2020-01-01').toBe(true)

    const edited = await caller.tasks.editUpdate({ id: update.id, body: 'התקדמות טובה' })
    expect(edited?.body).toBe('התקדמות טובה')
    await caller.tasks.deleteUpdate({ id: update.id })
    expect(await db.select().from(taskUpdates).where(eq(taskUpdates.taskId, task.id))).toHaveLength(0)
  })

  it('rejects an empty note and an unknown task', async () => {
    const caller = await createTestCaller()
    const task = await caller.tasks.create({ title: 'ריק' })

    await expect(caller.tasks.addUpdate({ taskId: task.id, body: '   ' })).rejects.toThrow()
    await expect(caller.tasks.addUpdate({ taskId: 'nope', body: 'x' })).rejects.toThrow('המשימה לא נמצאה')
  })
})

describe('task origin', () => {
  it('derives the origin from the commitment, meeting, Notion or manual creation', async () => {
    const caller = await createTestCaller()
    const db = getTestDb()
    const fromChat = await caller.tasks.create({ title: 'מקבוצה' })
    const manual = await caller.tasks.create({ title: 'ידנית' })
    const now = new Date().toISOString()
    await db.insert(commitments).values({
      id: 'c1',
      owner: 'me',
      content: 'לשלוח הצעה',
      source: 'whatsapp_group',
      sourceChatName: 'צוות מכירות',
      sourceSnippet: 'תשלח לי הצעה עד חמישי',
      status: 'accepted',
      taskId: fromChat.id,
      createdAt: now,
      updatedAt: now,
    })

    const list = await caller.tasks.list()
    const chat = list.find((t) => t.id === fromChat.id)!.origin
    expect(chat).toMatchObject({ kind: 'whatsapp', label: 'וואטסאפ · קבוצה · צוות מכירות', snippet: 'תשלח לי הצעה עד חמישי' })
    expect(list.find((t) => t.id === manual.id)!.origin.kind).toBe('manual')
  })

  it('resolveTaskOrigin precedence and labels', () => {
    const base = { source: 'manual', meetingId: null, notionDb: null }
    const slack = resolveTaskOrigin(base, { source: 'slack_channel', sourceChatName: '#sales', sourceSnippet: null }, null)
    expect(slack).toMatchObject({ kind: 'slack', label: 'Slack · #sales' })
    const meeting = resolveTaskOrigin({ ...base, meetingId: 'm1' }, null, 'סקירה שבועית')
    expect(meeting).toMatchObject({ kind: 'meeting', label: 'פגישה · סקירה שבועית', meetingId: 'm1' })
    const notion = resolveTaskOrigin({ ...base, source: 'notion', notionDb: 'DAZ Tasks', subWorldName: 'Management' }, null, null)
    expect(notion).toMatchObject({ kind: 'notion', label: 'Notion · Management' })
    expect(resolveTaskOrigin(base, null, null).kind).toBe('manual')
    // A commitment beats the meeting the task was opened from.
    const both = resolveTaskOrigin({ ...base, meetingId: 'm1' }, { source: 'voice', sourceChatName: null, sourceSnippet: null }, 'x')
    expect(both.kind).toBe('voice')
  })
})
