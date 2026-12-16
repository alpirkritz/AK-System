import { describe, it, expect, beforeEach } from 'vitest'
import { eq } from 'drizzle-orm'
import { createTestCaller, resetDb, getTestDb } from '../test-utils'
import { meetings, meetingSeries, meetingTopics, tasks } from '@ak-system/database'

const PAST = '2020-01-01'
const FUTURE = '2099-01-01'
const FUTURE2 = '2099-02-01'

async function setup() {
  const caller = await createTestCaller()
  const itzik = await caller.people.create({ name: 'איציק' })
  // people ids are timestamp-based; avoid a same-millisecond collision
  await new Promise((r) => setTimeout(r, 5))
  const dana = await caller.people.create({ name: 'דנה' })
  return { caller, itzik, dana }
}

async function seriesWithMeeting(caller: Awaited<ReturnType<typeof createTestCaller>>, date: string) {
  const now = new Date().toISOString()
  const db = getTestDb()
  const seriesId = 'ser' + Math.random().toString(36).slice(2, 8)
  await db.insert(meetingSeries).values({ id: seriesId, title: 'פגישת מנהלים', createdAt: now, updatedAt: now })
  const m = await caller.meetings.create({ title: 'פגישת מנהלים', date })
  await db.update(meetings).set({ seriesId }).where(eq(meetings.id, m.id))
  return { seriesId, meeting: m }
}

describe('meetingTopics', () => {
  beforeEach(async () => {
    await resetDb()
  })

  it('requires exactly one anchor', async () => {
    const { caller, itzik } = await setup()
    await expect(caller.meetingTopics.create({ body: 'x' })).rejects.toThrow()
    await expect(caller.meetingTopics.create({ body: 'x', personId: itzik.id, seriesId: 's1' })).rejects.toThrow()
    await expect(caller.meetingTopics.create({ body: 'x', personId: 'nope' })).rejects.toThrow('האדם לא נמצא')
    await expect(caller.meetingTopics.create({ body: '   ', personId: itzik.id })).rejects.toThrow()
  })

  it('shows a person-anchored topic on an upcoming meeting that person attends, and not on others', async () => {
    const { caller, itzik, dana } = await setup()
    const withItzik = await caller.meetings.create({ title: '1:1', date: FUTURE, peopleIds: [itzik.id] })
    const withDana = await caller.meetings.create({ title: 'אחר', date: FUTURE, peopleIds: [dana.id] })
    const t = await caller.meetingTopics.create({ body: 'תמחור', personId: itzik.id })
    expect(t.anchor).toEqual({ kind: 'person', id: itzik.id, label: 'איציק' })

    const a = await caller.meetingTopics.listForMeeting({ meetingId: withItzik.id })
    expect(a.open.map((x) => x.id)).toEqual([t.id])
    const b = await caller.meetingTopics.listForMeeting({ meetingId: withDana.id })
    expect(b.open).toHaveLength(0)
  })

  it('shows a series-anchored topic on a meeting of that series', async () => {
    const { caller } = await setup()
    const { seriesId, meeting } = await seriesWithMeeting(caller, FUTURE)
    const t = await caller.meetingTopics.create({ body: 'תקציב Q1', seriesId })
    expect(t.anchor.label).toBe('פגישת מנהלים')
    const res = await caller.meetingTopics.listForMeeting({ meetingId: meeting.id })
    expect(res.open.map((x) => x.id)).toEqual([t.id])
  })

  it('never adds open topics to a past meeting', async () => {
    const { caller, itzik } = await setup()
    const past = await caller.meetings.create({ title: 'ישנה', date: PAST, peopleIds: [itzik.id] })
    await caller.meetingTopics.create({ body: 'x', personId: itzik.id })
    const res = await caller.meetingTopics.listForMeeting({ meetingId: past.id })
    expect(res.open).toHaveLength(0)
  })

  it('discussed closes the topic and records it under that meeting', async () => {
    const { caller, itzik } = await setup()
    const m = await caller.meetings.create({ title: '1:1', date: FUTURE, peopleIds: [itzik.id] })
    const t = await caller.meetingTopics.create({ body: 'x', personId: itzik.id })
    const done = await caller.meetingTopics.setStatus({ id: t.id, action: 'discussed', meetingId: m.id })
    expect(done.status).toBe('discussed')
    expect(done.handledMeetingId).toBe(m.id)
    const res = await caller.meetingTopics.listForMeeting({ meetingId: m.id })
    expect(res.open).toHaveLength(0)
    expect(res.handled.map((x) => x.id)).toEqual([t.id])
  })

  it('requires a meeting for discussed and deferred', async () => {
    const { caller, itzik } = await setup()
    const t = await caller.meetingTopics.create({ body: 'x', personId: itzik.id })
    await expect(caller.meetingTopics.setStatus({ id: t.id, action: 'discussed' })).rejects.toThrow()
    await expect(caller.meetingTopics.setStatus({ id: t.id, action: 'deferred' })).rejects.toThrow()
  })

  it('deferred stays open, counts once per meeting, and returns on the next meeting', async () => {
    const { caller, itzik } = await setup()
    const m1 = await caller.meetings.create({ title: '1:1 א', date: FUTURE, peopleIds: [itzik.id] })
    const m2 = await caller.meetings.create({ title: '1:1 ב', date: FUTURE2, peopleIds: [itzik.id] })
    const t = await caller.meetingTopics.create({ body: 'x', personId: itzik.id })

    await caller.meetingTopics.setStatus({ id: t.id, action: 'deferred', meetingId: m1.id })
    const again = await caller.meetingTopics.setStatus({ id: t.id, action: 'deferred', meetingId: m1.id })
    expect(again.status).toBe('open')
    expect(again.deferredCount).toBe(1)

    const r1 = await caller.meetingTopics.listForMeeting({ meetingId: m1.id })
    expect(r1.open).toHaveLength(0)
    expect(r1.deferred.map((x) => x.id)).toEqual([t.id])

    const r2 = await caller.meetingTopics.listForMeeting({ meetingId: m2.id })
    expect(r2.open.map((x) => x.id)).toEqual([t.id])

    const second = await caller.meetingTopics.setStatus({ id: t.id, action: 'deferred', meetingId: m2.id })
    expect(second.deferredCount).toBe(2)
  })

  it('reopen undoes a deferral and brings back a closed topic', async () => {
    const { caller, itzik } = await setup()
    const m = await caller.meetings.create({ title: '1:1', date: FUTURE, peopleIds: [itzik.id] })
    const t = await caller.meetingTopics.create({ body: 'x', personId: itzik.id })

    await caller.meetingTopics.setStatus({ id: t.id, action: 'deferred', meetingId: m.id })
    const undone = await caller.meetingTopics.setStatus({ id: t.id, action: 'reopen' })
    expect(undone.deferredCount).toBe(0)
    expect(undone.lastDeferredMeetingId).toBeNull()

    await caller.meetingTopics.setStatus({ id: t.id, action: 'discussed', meetingId: m.id })
    const reopened = await caller.meetingTopics.setStatus({ id: t.id, action: 'reopen' })
    expect(reopened.status).toBe('open')
    expect(reopened.handledMeetingId).toBeNull()
  })

  it('convertToTask creates a task on the meeting and closes the topic', async () => {
    const { caller, itzik } = await setup()
    const m = await caller.meetings.create({ title: '1:1', date: FUTURE, peopleIds: [itzik.id] })
    const t = await caller.meetingTopics.create({ body: 'לשלוח הצעה', personId: itzik.id })
    const res = await caller.meetingTopics.convertToTask({ id: t.id, meetingId: m.id })
    expect(res.topic.status).toBe('converted')
    expect(res.topic.taskId).toBe(res.taskId)
    const [task] = await getTestDb().select().from(tasks).where(eq(tasks.id, res.taskId))
    expect(task.title).toBe('לשלוח הצעה')
    expect(task.meetingId).toBe(m.id)
    await expect(caller.meetingTopics.convertToTask({ id: t.id, meetingId: m.id })).rejects.toThrow()
  })

  it('update edits text and delete removes the topic', async () => {
    const { caller, itzik } = await setup()
    const t = await caller.meetingTopics.create({ body: 'a', personId: itzik.id })
    const u = await caller.meetingTopics.update({ id: t.id, body: 'b', note: 'הקשר' })
    expect(u.body).toBe('b')
    expect(u.note).toBe('הקשר')
    await caller.meetingTopics.delete({ id: t.id })
    expect(await caller.meetingTopics.listForPerson({ personId: itzik.id })).toHaveLength(0)
  })

  it('deleting a person cascades to their topics', async () => {
    const { caller, itzik } = await setup()
    await caller.meetingTopics.create({ body: 'a', personId: itzik.id })
    await caller.people.delete({ id: itzik.id })
    expect(await getTestDb().select().from(meetingTopics)).toHaveLength(0)
  })
})

describe('meetingTopics on recurring meetings', () => {
  beforeEach(async () => {
    await resetDb()
  })

  it('create({ meetingId }) on a recurring meeting anchors to its series and shows on the next occurrence', async () => {
    const caller = await createTestCaller()
    const first = await caller.meetings.create({ title: 'סטטוס שבועי', date: FUTURE, recurring: 'weekly', recurrenceDay: 'sunday' })
    const second = await caller.meetings.create({ title: 'סטטוס שבועי', date: FUTURE2, recurring: 'weekly', recurrenceDay: 'sunday' })

    const t = await caller.meetingTopics.create({ body: 'לבקש הקצאת תקציב', meetingId: first.id })
    expect(t.anchor.kind).toBe('series')

    const res = await caller.meetingTopics.listForMeeting({ meetingId: second.id })
    expect(res.open.map((x) => x.id)).toEqual([t.id])
  })

  it('a recurring meeting with no seriesId is matched to the manual series by title and day, and gets linked on create', async () => {
    const caller = await createTestCaller()
    const withSeries = await caller.meetings.create({ title: 'ישיבת הנהלה', date: FUTURE, recurring: 'weekly', recurrenceDay: 'monday' })
    const orphan = await caller.meetings.create({ title: 'ישיבת הנהלה', date: FUTURE2, recurring: 'weekly', recurrenceDay: 'monday' })
    await getTestDb().update(meetings).set({ seriesId: null }).where(eq(meetings.id, orphan.id))

    const t = await caller.meetingTopics.create({ body: 'x', meetingId: withSeries.id })
    const res = await caller.meetingTopics.listForMeeting({ meetingId: orphan.id })
    expect(res.seriesId).toBe(t.seriesId)
    expect(res.open.map((x) => x.id)).toEqual([t.id])
  })

  it('create({ meetingId }) builds the series for a recurring meeting that has none', async () => {
    const caller = await createTestCaller()
    const m = await caller.meetings.create({ title: 'חוזרת ללא סדרה', date: FUTURE, recurring: 'weekly' })
    await getTestDb().update(meetings).set({ seriesId: null }).where(eq(meetings.id, m.id))
    await getTestDb().delete(meetingSeries)

    const t = await caller.meetingTopics.create({ body: 'x', meetingId: m.id })
    expect(t.seriesId).toBeTruthy()
    const [row] = await getTestDb().select().from(meetings).where(eq(meetings.id, m.id))
    expect(row.seriesId).toBe(t.seriesId)
  })

  it('rejects meetingId for a meeting that is not recurring', async () => {
    const caller = await createTestCaller()
    const m = await caller.meetings.create({ title: 'חד פעמית', date: FUTURE })
    await expect(caller.meetingTopics.create({ body: 'x', meetingId: m.id })).rejects.toThrow('אינה חוזרת')
  })

  it('on a meeting that is over, matching topics are pending (not open)', async () => {
    const caller = await createTestCaller()
    const past = await caller.meetings.create({ title: 'סטטוס שבועי', date: PAST, recurring: 'weekly', recurrenceDay: 'sunday' })
    const t = await caller.meetingTopics.create({ body: 'לפגישה הבאה', meetingId: past.id })
    const res = await caller.meetingTopics.listForMeeting({ meetingId: past.id })
    expect(res.upcoming).toBe(false)
    expect(res.open).toHaveLength(0)
    expect(res.pending.map((x) => x.id)).toEqual([t.id])
  })
})
