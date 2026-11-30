import { z } from 'zod'
import { TRPCError } from '@trpc/server'
import { router, protectedProcedure } from '../trpc'
import {
  getConnection,
  saveState,
  type Provider,
  type StorageState,
} from '../services/connector-store'
import { extractOutlookBearer } from '../services/outlook-token'
import { refreshAllConnectors } from '../services/connector-refresh'
import { syncOutlookCalendar, getCalendarSnapshot } from '../services/connector-calendar-sync'
import { withOutlook } from '../services/outlook-api'
import { searchMail, getMail, listCalendar } from '../services/outlook-client'
import { withSlack } from '../services/slack-api'
import { searchMessages } from '../services/slack-user-client'
import {
  stageAction,
  claimForConfirm,
  listPending,
  markDone,
  discard,
  WriteActionError,
  type WriteKind,
} from '../services/connector-write-actions'
import { executeConfirmed } from '../services/connector-executor'

const recipient = z.object({ address: z.string().min(1), name: z.string().optional() })
const recipients = z.array(recipient).min(1)
const names = (rs: Array<{ address: string; name?: string }>) => rs.map((r) => r.name ?? r.address).join(', ')

async function stage(provider: Provider, kind: WriteKind, summary: string, payload: unknown) {
  return stageAction({ provider, kind, summary, payload })
}

export const connectorsRouter = router({
  // ---- status / lifecycle ----
  status: protectedProcedure.query(async () => {
    const providers: Provider[] = ['outlook', 'slack']
    const rows = await Promise.all(providers.map((p) => getConnection(p)))
    return providers.map((provider, i) => {
      const c = rows[i]
      return c
        ? {
            provider,
            connected: c.status === 'connected',
            status: c.status,
            lastRefreshAt: c.lastRefreshAt,
            lastRefreshOk: c.lastRefreshOk === 1,
            tokenExpiresAt: c.tokenExpiresAt,
            scopes: c.scopes,
            lastError: c.lastError,
          }
        : { provider, connected: false, status: 'missing' as const }
    })
  }),

  /** Receive a captured storage_state (raw) and store it encrypted, per provider. */
  importState: protectedProcedure
    .input(z.object({ state: z.any() }))
    .mutation(async ({ input }) => {
      const state = input.state as StorageState
      const bearer = extractOutlookBearer(state)
      const tokenExpiresAt = bearer ? new Date(bearer.expiresAt * 1000).toISOString() : null
      await saveState('outlook', state, { label: 'Outlook (work)', tokenExpiresAt })
      await saveState('slack', state, { label: 'Slack (work)' })
      return { ok: true }
    }),

  /** Keep-alive — called by the 6-hourly cron. */
  refreshAll: protectedProcedure.mutation(async () => {
    return refreshAllConnectors()
  }),

  /** Calendar snapshot sync — called by the 5-minute cron. */
  syncCalendar: protectedProcedure
    .input(z.object({ backDays: z.number().optional(), aheadDays: z.number().optional() }).optional())
    .mutation(async ({ input }) => {
      return syncOutlookCalendar(input ?? {})
    }),

  // ---- reads ----
  searchMail: protectedProcedure
    .input(z.object({ query: z.string().optional(), top: z.number().int().min(1).max(50).optional() }))
    .query(async ({ input }) => {
      const msgs = await withOutlook((t) => searchMail(t, input))
      return msgs.map((m) => ({
        id: m.Id,
        subject: m.Subject,
        receivedAt: m.ReceivedDateTime,
        isRead: m.IsRead,
        from: m.From?.EmailAddress?.Name ?? m.From?.EmailAddress?.Address ?? null,
        preview: m.BodyPreview ?? null,
      }))
    }),

  getMail: protectedProcedure.input(z.object({ id: z.string().min(1) })).query(async ({ input }) => {
    const m = await withOutlook((t) => getMail(t, input.id))
    return {
      id: m.Id,
      subject: m.Subject,
      receivedAt: m.ReceivedDateTime,
      isRead: m.IsRead,
      from: m.From?.EmailAddress?.Name ?? m.From?.EmailAddress?.Address ?? null,
      body: m.Body?.Content ?? m.BodyPreview ?? null,
      bodyType: m.Body?.ContentType ?? 'Text',
    }
  }),

  /** Calendar window. Reads the snapshot by default; `live` hits Outlook directly. */
  listCalendar: protectedProcedure
    .input(z.object({ from: z.string().optional(), to: z.string().optional(), live: z.boolean().optional() }))
    .query(async ({ input }) => {
      if (input.live) {
        const start = input.from ?? new Date().toISOString().slice(0, 19)
        const end = input.to ?? new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 19)
        const events = await withOutlook((t) => listCalendar(t, { start, end }))
        return events.map((e) => ({
          eventId: e.Id,
          subject: e.Subject,
          startAt: e.Start?.DateTime ?? null,
          endAt: e.End?.DateTime ?? null,
          isAllDay: !!e.IsAllDay,
          location: e.Location?.DisplayName ?? null,
          responseStatus: e.ResponseStatus?.Response ?? null,
          webLink: e.WebLink ?? null,
        }))
      }
      return getCalendarSnapshot({ from: input.from, to: input.to })
    }),

  /** For the morning brief: unread mail + invitations awaiting a response. */
  unreadAndInvites: protectedProcedure.query(async () => {
    const unread = await withOutlook((t) => searchMail(t, { query: 'isread:false', top: 25 }))
    const snap = await getCalendarSnapshot({ from: new Date().toISOString().slice(0, 19) })
    return {
      unread: unread.map((m) => ({ id: m.Id, subject: m.Subject, from: m.From?.EmailAddress?.Name ?? null })),
      invites: snap
        .filter((e) => e.responseStatus === 'NotResponded' || e.responseStatus === 'TentativelyAccepted')
        .slice(0, 25)
        .map((e) => ({ eventId: e.eventId, subject: e.subject, startAt: e.startAt })),
    }
  }),

  slackSearch: protectedProcedure
    .input(z.object({ query: z.string().min(1), count: z.number().int().min(1).max(50).optional() }))
    .query(async ({ input }) => {
      const res = await withSlack((c) => searchMessages(c, input.query, { count: input.count }))
      return (res.messages?.matches ?? []).map((m) => ({
        text: m.text,
        ts: m.ts,
        channel: m.channel?.name ?? m.channel?.id ?? null,
      }))
    }),

  // ---- writes: prepare (stage) ----
  prepareSendMail: protectedProcedure
    .input(z.object({ to: recipients, subject: z.string(), content: z.string(), cc: z.array(recipient).optional() }))
    .mutation(async ({ input }) => stage('outlook', 'sendMail', `שליחת מייל ל-${names(input.to)} — "${input.subject}"`, input)),

  prepareReply: protectedProcedure
    .input(z.object({ id: z.string().min(1), comment: z.string(), replyAll: z.boolean().optional() }))
    .mutation(async ({ input }) => stage('outlook', 'replyMail', `תשובה${input.replyAll ? ' לכולם' : ''} למייל`, input)),

  prepareForward: protectedProcedure
    .input(z.object({ id: z.string().min(1), to: recipients, comment: z.string().optional() }))
    .mutation(async ({ input }) => stage('outlook', 'forwardMail', `העברת מייל ל-${names(input.to)}`, input)),

  prepareCreateEvent: protectedProcedure
    .input(z.object({ subject: z.string(), start: z.string(), end: z.string(), attendees: z.array(recipient).optional(), location: z.string().optional(), content: z.string().optional() }))
    .mutation(async ({ input }) => stage('outlook', 'createEvent', `יצירת אירוע "${input.subject}" ב-${input.start}`, input)),

  prepareUpdateEvent: protectedProcedure
    .input(z.object({ id: z.string().min(1), subject: z.string().optional(), start: z.string().optional(), end: z.string().optional(), location: z.string().optional(), content: z.string().optional() }))
    .mutation(async ({ input }) => stage('outlook', 'updateEvent', `עדכון אירוע`, input)),

  prepareCancelEvent: protectedProcedure
    .input(z.object({ id: z.string().min(1), comment: z.string().optional() }))
    .mutation(async ({ input }) => stage('outlook', 'cancelEvent', `ביטול אירוע`, input)),

  prepareRespondInvite: protectedProcedure
    .input(z.object({ id: z.string().min(1), response: z.enum(['accept', 'decline', 'tentativelyAccept']), comment: z.string().optional() }))
    .mutation(async ({ input }) => {
      const he = { accept: 'אישור', decline: 'דחייה', tentativelyAccept: 'אישור מותנה' }[input.response]
      return stage('outlook', 'respondInvite', `${he} הזמנה ליומן`, input)
    }),

  prepareSlackSend: protectedProcedure
    .input(z.object({ channel: z.string().min(1), text: z.string().min(1), threadTs: z.string().optional() }))
    .mutation(async ({ input }) => stage('slack', input.threadTs ? 'slackReply' : 'slackSend', `שליחת הודעת Slack`, input)),

  // ---- writes: confirm / inbox ----
  pendingWrites: protectedProcedure.query(async () => listPending()),

  confirmAction: protectedProcedure
    .input(z.object({ actionId: z.string().min(1) }))
    .mutation(async ({ input }) => {
      let claimed
      try {
        claimed = await claimForConfirm(input.actionId)
      } catch (err) {
        const code = err instanceof WriteActionError ? err.code : 'not_found'
        throw new TRPCError({ code: code === 'not_found' ? 'NOT_FOUND' : 'BAD_REQUEST', message: (err as Error).message })
      }
      try {
        await executeConfirmed(claimed)
        await markDone(input.actionId, true)
        return { ok: true }
      } catch (err) {
        await markDone(input.actionId, false)
        throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: (err as Error).message })
      }
    }),

  discardAction: protectedProcedure
    .input(z.object({ actionId: z.string().min(1) }))
    .mutation(async ({ input }) => {
      await discard(input.actionId)
      return { ok: true }
    }),
})
