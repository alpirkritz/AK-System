import { z } from 'zod'
import { TRPCError } from '@trpc/server'
import { and, eq, inArray, isNull, isNotNull, or, desc } from 'drizzle-orm'
import { meetings, meetingPeople, meetingSeries, meetingTopics, people } from '@ak-system/database'
import { router, protectedProcedure, type Context } from '../trpc'
import { tasksRouter } from './tasks'
import { ensureManualSeries } from './meetings'

type TopicRow = typeof meetingTopics.$inferSelect

export type TopicAnchor = { kind: 'person' | 'series'; id: string; label: string }
export type Topic = TopicRow & { anchor: TopicAnchor }

const idInput = z.object({ id: z.string().min(1) })

const bodySchema = z.string().trim().min(1).max(500)
const noteSchema = z.string().trim().max(2000)

/** Meeting dates are plain `YYYY-MM-DD` strings in the owner's timezone. */
function todayInJerusalem(): string {
  return new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Jerusalem' })
}

async function withAnchors(db: Context['db'], rows: TopicRow[]): Promise<Topic[]> {
  const personIds = [...new Set(rows.map((r) => r.personId).filter((v): v is string => !!v))]
  const seriesIds = [...new Set(rows.map((r) => r.seriesId).filter((v): v is string => !!v))]
  const [personRows, seriesRows] = await Promise.all([
    personIds.length ? db.select({ id: people.id, name: people.name }).from(people).where(inArray(people.id, personIds)) : [],
    seriesIds.length ? db.select({ id: meetingSeries.id, title: meetingSeries.title }).from(meetingSeries).where(inArray(meetingSeries.id, seriesIds)) : [],
  ])
  const personName = new Map(personRows.map((p) => [p.id, p.name]))
  const seriesTitle = new Map(seriesRows.map((s) => [s.id, s.title]))
  return rows.map((r) => ({
    ...r,
    anchor: r.personId
      ? { kind: 'person' as const, id: r.personId, label: personName.get(r.personId) ?? '' }
      : { kind: 'series' as const, id: r.seriesId ?? '', label: seriesTitle.get(r.seriesId ?? '') ?? '' },
  }))
}

async function getTopic(db: Context['db'], id: string): Promise<TopicRow> {
  const [row] = await db.select().from(meetingTopics).where(eq(meetingTopics.id, id))
  if (!row) throw new TRPCError({ code: 'NOT_FOUND', message: 'הנושא לא נמצא' })
  return row
}

async function oneWithAnchor(db: Context['db'], id: string): Promise<Topic> {
  return (await withAnchors(db, [await getTopic(db, id)]))[0]
}


type MeetingRow = typeof meetings.$inferSelect

/**
 * The series a meeting belongs to. A meeting flagged "recurring" that never got a
 * `seriesId` (older rows, or flagged from the app) still counts: it is matched to the
 * manual series with the same title and recurrence day, if one exists.
 */
async function matchingSeriesId(db: Context['db'], meeting: MeetingRow): Promise<string | null> {
  if (meeting.seriesId) return meeting.seriesId
  if (!meeting.recurring) return null
  const candidates = await db
    .select({ id: meetingSeries.id, recurrenceDay: meetingSeries.recurrenceDay })
    .from(meetingSeries)
    .where(and(eq(meetingSeries.title, meeting.title), isNull(meetingSeries.googleRecurringEventId)))
  return candidates.find((s) => (s.recurrenceDay ?? null) === (meeting.recurrenceDay ?? null))?.id ?? null
}

/** Series for a recurring meeting, created on demand and written back so later meetings match too. */
async function ensureSeriesForMeeting(db: Context['db'], meeting: MeetingRow): Promise<string> {
  const existing = await matchingSeriesId(db, meeting)
  if (existing) {
    if (!meeting.seriesId) await db.update(meetings).set({ seriesId: existing }).where(eq(meetings.id, meeting.id))
    return existing
  }
  if (!meeting.recurring) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: 'הפגישה אינה חוזרת — בחרו אדם לעגן אליו את הנושא' })
  }
  const seriesId = await ensureManualSeries(
    { db },
    { title: meeting.title, recurring: meeting.recurring, recurrenceDay: meeting.recurrenceDay ?? null },
  )
  if (!seriesId) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'יצירת הסדרה נכשלה' })
  // Every not-yet-linked occurrence of the same recurring meeting joins the series.
  const siblings = await db
    .select({ id: meetings.id, recurrenceDay: meetings.recurrenceDay })
    .from(meetings)
    .where(and(eq(meetings.title, meeting.title), isNotNull(meetings.recurring), isNull(meetings.seriesId), isNull(meetings.calendarEventId)))
  const ids = siblings.filter((m) => (m.recurrenceDay ?? null) === (meeting.recurrenceDay ?? null)).map((m) => m.id)
  if (!ids.includes(meeting.id)) ids.push(meeting.id)
  await db.update(meetings).set({ seriesId }).where(inArray(meetings.id, ids))
  return seriesId
}

function newId() {
  return 'mt' + Date.now() + Math.random().toString(36).slice(2, 7)
}

export const meetingTopicsRouter = router({
  /**
   * Everything the owner wanted to raise that fits this meeting.
   * - `open`: still-open topics anchored to this meeting's series or to one of its people
   *   (only for a meeting that is today or later — an old meeting never grows new agenda).
   * - `pending`: the same match for a meeting that is already over; they wait for the next one.
   * - `deferred`: topics pushed to the next meeting from this one.
   * - `handled`: topics discussed / converted / dropped at this meeting.
   */
  listForMeeting: protectedProcedure
    .input(z.object({ meetingId: z.string().min(1) }))
    .query(async ({ ctx, input }) => {
      const [meeting] = await ctx.db.select().from(meetings).where(eq(meetings.id, input.meetingId))
      if (!meeting) throw new TRPCError({ code: 'NOT_FOUND', message: 'הפגישה לא נמצאה' })

      const attendees = await ctx.db
        .select({ personId: meetingPeople.personId })
        .from(meetingPeople)
        .where(eq(meetingPeople.meetingId, meeting.id))
      const personIds = attendees.map((a) => a.personId)

      const matchedSeriesId = await matchingSeriesId(ctx.db, meeting)
      const anchorClauses = []
      if (matchedSeriesId) anchorClauses.push(eq(meetingTopics.seriesId, matchedSeriesId))
      if (personIds.length) anchorClauses.push(inArray(meetingTopics.personId, personIds))

      const upcoming = meeting.date >= todayInJerusalem()
      const matchingRows = anchorClauses.length
        ? await ctx.db
            .select()
            .from(meetingTopics)
            .where(and(eq(meetingTopics.status, 'open'), or(...anchorClauses)))
            .orderBy(meetingTopics.createdAt)
        : []

      const deferredRows = await ctx.db
        .select()
        .from(meetingTopics)
        .where(and(eq(meetingTopics.status, 'open'), eq(meetingTopics.lastDeferredMeetingId, meeting.id)))
        .orderBy(meetingTopics.createdAt)
      const handledRows = await ctx.db
        .select()
        .from(meetingTopics)
        .where(and(eq(meetingTopics.handledMeetingId, meeting.id), inArray(meetingTopics.status, ['discussed', 'converted', 'dropped'])))
        .orderBy(meetingTopics.createdAt)

      const waiting = matchingRows.filter((r) => r.lastDeferredMeetingId !== meeting.id)
      const [waitingT, deferredT, handledT] = await Promise.all([
        withAnchors(ctx.db, waiting),
        withAnchors(ctx.db, deferredRows),
        withAnchors(ctx.db, handledRows),
      ])
      // On a meeting that is over, the matching topics are not on its agenda — they wait for the next one.
      return {
        upcoming,
        seriesId: matchedSeriesId,
        recurring: Boolean(meeting.recurring || meeting.seriesId),
        open: upcoming ? waitingT : [],
        pending: upcoming ? [] : waitingT,
        deferred: deferredT,
        handled: handledT,
      }
    }),

  listForPerson: protectedProcedure
    .input(z.object({ personId: z.string().min(1) }))
    .query(async ({ ctx, input }) => {
      const rows = await ctx.db
        .select()
        .from(meetingTopics)
        .where(and(eq(meetingTopics.personId, input.personId), eq(meetingTopics.status, 'open')))
        .orderBy(meetingTopics.createdAt)
      return withAnchors(ctx.db, rows)
    }),

  listForSeries: protectedProcedure
    .input(z.object({ seriesId: z.string().min(1) }))
    .query(async ({ ctx, input }) => {
      const rows = await ctx.db
        .select()
        .from(meetingTopics)
        .where(and(eq(meetingTopics.seriesId, input.seriesId), eq(meetingTopics.status, 'open')))
        .orderBy(meetingTopics.createdAt)
      return withAnchors(ctx.db, rows)
    }),

  /** Open topics across everything, for a future "all my topics" view and quick add pickers. */
  listOpen: protectedProcedure.query(async ({ ctx }) => {
    const rows = await ctx.db
      .select()
      .from(meetingTopics)
      .where(eq(meetingTopics.status, 'open'))
      .orderBy(desc(meetingTopics.createdAt))
    return withAnchors(ctx.db, rows)
  }),

  create: protectedProcedure
    .input(
      z
        .object({
          body: bodySchema,
          note: noteSchema.optional(),
          personId: z.string().min(1).optional(),
          seriesId: z.string().min(1).optional(),
          /** "This recurring meeting": anchors to its series (created if it has none yet). */
          meetingId: z.string().min(1).optional(),
        })
        .refine((v) => [v.personId, v.seriesId, v.meetingId].filter(Boolean).length === 1, {
          message: 'יש לבחור אדם, סדרת פגישות או פגישה חוזרת (בדיוק אחד)',
        }),
    )
    .mutation(async ({ ctx, input }) => {
      let seriesId = input.seriesId
      if (input.meetingId) {
        const [m] = await ctx.db.select().from(meetings).where(eq(meetings.id, input.meetingId))
        if (!m) throw new TRPCError({ code: 'NOT_FOUND', message: 'הפגישה לא נמצאה' })
        seriesId = await ensureSeriesForMeeting(ctx.db, m)
      }
      if (input.personId) {
        const [p] = await ctx.db.select({ id: people.id }).from(people).where(eq(people.id, input.personId))
        if (!p) throw new TRPCError({ code: 'NOT_FOUND', message: 'האדם לא נמצא' })
      } else if (seriesId) {
        const [s] = await ctx.db.select({ id: meetingSeries.id }).from(meetingSeries).where(eq(meetingSeries.id, seriesId))
        if (!s) throw new TRPCError({ code: 'NOT_FOUND', message: 'הסדרה לא נמצאה' })
      }
      const id = newId()
      const now = new Date().toISOString()
      await ctx.db.insert(meetingTopics).values({
        id,
        body: input.body,
        note: input.note || null,
        personId: input.personId ?? null,
        seriesId: seriesId ?? null,
        status: 'open',
        deferredCount: 0,
        createdAt: now,
        updatedAt: now,
      })
      return oneWithAnchor(ctx.db, id)
    }),

  update: protectedProcedure
    .input(z.object({ id: z.string().min(1), body: bodySchema.optional(), note: noteSchema.nullable().optional() }))
    .mutation(async ({ ctx, input }) => {
      await getTopic(ctx.db, input.id)
      const patch: Partial<typeof meetingTopics.$inferInsert> = { updatedAt: new Date().toISOString() }
      if (input.body !== undefined) patch.body = input.body
      if (input.note !== undefined) patch.note = input.note || null
      await ctx.db.update(meetingTopics).set(patch).where(eq(meetingTopics.id, input.id))
      return oneWithAnchor(ctx.db, input.id)
    }),

  setStatus: protectedProcedure
    .input(
      z
        .object({
          id: z.string().min(1),
          action: z.enum(['discussed', 'deferred', 'dropped', 'reopen']),
          meetingId: z.string().min(1).optional(),
        })
        .refine((v) => (v.action === 'discussed' || v.action === 'deferred' ? !!v.meetingId : true), {
          message: 'נדרשת פגישה לסימון נדון או נדחה',
        }),
    )
    .mutation(async ({ ctx, input }) => {
      const topic = await getTopic(ctx.db, input.id)
      const now = new Date().toISOString()
      let patch: Partial<typeof meetingTopics.$inferInsert> = { updatedAt: now }

      if (input.action === 'discussed') {
        patch = { ...patch, status: 'discussed', handledMeetingId: input.meetingId!, handledAt: now }
      } else if (input.action === 'dropped') {
        patch = { ...patch, status: 'dropped', handledMeetingId: input.meetingId ?? null, handledAt: now }
      } else if (input.action === 'deferred') {
        // Deferring twice from the same meeting must not inflate the count.
        if (topic.status === 'open' && topic.lastDeferredMeetingId !== input.meetingId) {
          patch = { ...patch, deferredCount: topic.deferredCount + 1, lastDeferredMeetingId: input.meetingId! }
        }
      } else {
        // reopen: undo a deferral if that's the current state, otherwise bring a closed topic back.
        if (topic.status === 'open') {
          if (topic.lastDeferredMeetingId) {
            patch = { ...patch, deferredCount: Math.max(0, topic.deferredCount - 1), lastDeferredMeetingId: null }
          }
        } else {
          patch = { ...patch, status: 'open', handledMeetingId: null, handledAt: null, lastDeferredMeetingId: null }
        }
      }
      await ctx.db.update(meetingTopics).set(patch).where(eq(meetingTopics.id, input.id))
      return oneWithAnchor(ctx.db, input.id)
    }),

  convertToTask: protectedProcedure
    .input(z.object({ id: z.string().min(1), meetingId: z.string().min(1).optional(), projectId: z.string().min(1).optional() }))
    .mutation(async ({ ctx, input }) => {
      const topic = await getTopic(ctx.db, input.id)
      if (topic.status !== 'open') {
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'אפשר להפוך למשימה רק נושא פתוח' })
      }
      const task = await tasksRouter.createCaller(ctx).create({
        title: topic.body,
        ...(input.meetingId ? { meetingId: input.meetingId } : {}),
        ...(input.projectId ? { projectId: input.projectId } : {}),
      })
      const now = new Date().toISOString()
      await ctx.db
        .update(meetingTopics)
        .set({ status: 'converted', taskId: task.id, handledMeetingId: input.meetingId ?? null, handledAt: now, updatedAt: now })
        .where(eq(meetingTopics.id, input.id))
      return { topic: await oneWithAnchor(ctx.db, input.id), taskId: task.id as string }
    }),

  delete: protectedProcedure.input(idInput).mutation(async ({ ctx, input }) => {
    await ctx.db.delete(meetingTopics).where(eq(meetingTopics.id, input.id))
    return { ok: true as const }
  }),
})
