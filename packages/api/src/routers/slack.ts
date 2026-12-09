/**
 * Slack read-only integration — tRPC router.
 * Manages the OAuth connection, channel configuration, and user identity sync.
 */
import { z } from 'zod'
import { TRPCError } from '@trpc/server'
import { and, desc, eq, gte, sql } from 'drizzle-orm'
import { protectedProcedure, router } from '../trpc'
import { people, personExternalIds, projects, slackChannels, slackMembers, slackMessages, type SlackChannel } from '@ak-system/database'
import { attachSlackMemberToPerson, slackMemberName, unlinkSlackMember } from '../services/slack-cache-ingest'
import { slackBridgeStatus } from '../services/slack-capture'
import { getSlackCronStatus, runSlackCron, setSlackCronEnabled } from '../services/slack-cron'
import { getSlackSyncStatus, runAndRecordSlackSync } from '../services/slack-ec2-sync'
import { suggestPeopleForMembers } from '../services/slack-member-suggest'
import { getConnection } from '../services/connector-store'
import { slackGroupInsight } from '../services/slack-group-insights'
import { matchChannelToProject } from '../services/slack-project-match'
import { WHATSAPP_WINDOWS } from '../lib/whatsapp-time-window'
import { peopleRouter } from './people'
import {
  getActiveConnection,
  revokeConnection,
  syncChannels,
  syncSlackUsers,
} from '../services/slack'

export const slackRouter = router({
  /** Group insights, like WhatsApp's: one conversation, summary | topics | style. */
  insights: router({
    forGroup: protectedProcedure
      .input(
        z.object({
          channelId: z.string().min(1),
          window: z.enum(WHATSAPP_WINDOWS).default('7d'),
          mode: z.enum(['summary', 'topics', 'style']).default('summary'),
          sinceHour: z.number().int().min(0).max(23).optional(),
          untilHour: z.number().int().min(1).max(24).optional(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        try {
          return await slackGroupInsight(ctx.db, input)
        } catch (err) {
          throw new TRPCError({ code: 'BAD_REQUEST', message: err instanceof Error ? err.message : 'insight failed' })
        }
      }),
  }),

  /** Slack cron (commitment scan + behavioral digests): switch and last run. */
  cronStatus: protectedProcedure.query(({ ctx }) => getSlackCronStatus(ctx.db)),

  setCronEnabled: protectedProcedure
    .input(z.object({ enabled: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      await setSlackCronEnabled(ctx.db, input.enabled)
      return getSlackCronStatus(ctx.db)
    }),

  /** Run the same work as the cron right now. Works even when the schedule is switched off. */
  runScan: protectedProcedure.mutation(async ({ ctx }) => {
    const { result } = await runSlackCron(ctx.db)
    return { result, status: await getSlackCronStatus(ctx.db) }
  }),

  /**
   * Status of the desktop-cache bridge: whether any Slack data has arrived, and when.
   * docs/specs/local-chat-cache-ingest.md
   */
  cacheStatus: protectedProcedure.query(async ({ ctx }) => {
    const status = await slackBridgeStatus(ctx.db)
    // lastIngestAt is the bridge heartbeat: it moves every run, with or without new messages.
    return { active: status.active, lastIngestAt: status.lastHeartbeatAt, lastMessageTs: status.lastMessageTs, messagesLast24h: status.messagesLast24h, stale: status.stale }
  }),

  /**
   * The EC2 session sync (docs/specs/slack-ec2-sync-whatsapp-parity.md): connector state and the
   * last run. The session itself is captured once on the Mac and kept alive by connectors-refresh.
   */
  syncStatus: protectedProcedure.query(async ({ ctx }) => {
    const conn = await getConnection('slack')
    const status = await getSlackSyncStatus(ctx.db)
    return {
      connected: conn?.status === 'connected',
      connectorStatus: conn?.status ?? 'missing',
      connectorError: conn?.lastError ?? null,
      lastRefreshAt: conn?.lastRefreshAt ?? null,
      ...status,
    }
  }),

  /** Run the EC2 sync once now. */
  syncNow: protectedProcedure.mutation(async ({ ctx }) => {
    const result = await runAndRecordSlackSync(ctx.db)
    if ('error' in result) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: result.error })
    return result
  }),

  /**
   * Slack people the bridge has seen, with their AK person link. `linked: false` is the
   * "אנשים מסלאק" to-do list (unlinked, not ignored, not me).
   */
  listMembers: protectedProcedure
    .input(z.object({ linked: z.boolean().optional() }).optional())
    .query(async ({ ctx, input }) => {
      const rows = await ctx.db
        .select({
          userId: slackMembers.userId,
          teamId: slackMembers.teamId,
          realName: slackMembers.realName,
          displayName: slackMembers.displayName,
          email: slackMembers.email,
          title: slackMembers.title,
          isSelf: slackMembers.isSelf,
          ignored: slackMembers.ignored,
          personId: personExternalIds.personId,
          personName: people.name,
        })
        .from(slackMembers)
        .leftJoin(
          personExternalIds,
          and(eq(personExternalIds.provider, 'slack'), eq(personExternalIds.externalId, slackMembers.userId)),
        )
        .leftJoin(people, eq(people.id, personExternalIds.personId))
      // Most recent conversation partner first.
      const lastSeen = new Map(
        (await ctx.db
          .select({ userId: slackMessages.userId, ts: sql<number>`max(${slackMessages.ts})` })
          .from(slackMessages)
          .groupBy(slackMessages.userId)).map((r) => [r.userId, Number(r.ts)]),
      )
      const list = rows
        .filter((r) => !r.isSelf)
        .filter((r) => (input?.linked === undefined ? true : input.linked ? !!r.personId : !r.personId && !r.ignored))
        .map((r) => ({ ...r, name: slackMemberName(r), isSelf: !!r.isSelf, ignored: !!r.ignored, lastMessageTs: lastSeen.get(r.userId) ?? null }))
        .sort((a, b) => (b.lastMessageTs ?? 0) - (a.lastMessageTs ?? 0))
      // A suggested contact for each unlinked member — shown with a one-click link, never auto-linked.
      const suggestions = await suggestPeopleForMembers(
        ctx.db,
        list.filter((r) => !r.personId).map((r) => ({ userId: r.userId, name: r.name, email: r.email })),
      )
      return list.map((r) => ({ ...r, suggestion: suggestions.get(r.userId) ?? null }))
    }),

  /** Links a Slack member to an existing person (and moves their unknown-sender commitments). */
  linkMember: protectedProcedure
    .input(z.object({ slackUserId: z.string().min(1), personId: z.string().min(1) }))
    .mutation(async ({ ctx, input }) => {
      const [person] = await ctx.db.select({ id: people.id }).from(people).where(eq(people.id, input.personId))
      if (!person) throw new TRPCError({ code: 'NOT_FOUND', message: 'האדם לא נמצא' })
      return attachSlackMemberToPerson(ctx.db, input.slackUserId, input.personId)
    }),

  /** Creates a person from the Slack profile (name, email) and links it. */
  createPersonFromMember: protectedProcedure
    .input(z.object({ slackUserId: z.string().min(1) }))
    .mutation(async ({ ctx, input }) => {
      const [m] = await ctx.db.select().from(slackMembers).where(eq(slackMembers.userId, input.slackUserId))
      if (!m) throw new TRPCError({ code: 'NOT_FOUND', message: 'משתמש הסלאק לא נמצא' })
      const person = await peopleRouter.createCaller(ctx).create({ name: slackMemberName(m), ...(m.email ? { email: m.email } : {}) })
      await attachSlackMemberToPerson(ctx.db, input.slackUserId, person.id)
      return { personId: person.id }
    }),

  unlinkMember: protectedProcedure
    .input(z.object({ slackUserId: z.string().min(1) }))
    .mutation(async ({ ctx, input }) => {
      await unlinkSlackMember(ctx.db, input.slackUserId)
      return { ok: true }
    }),

  /** Hides a member from the to-link list (bots-in-disguise, people you never deal with). */
  ignoreMember: protectedProcedure
    .input(z.object({ slackUserId: z.string().min(1), ignored: z.boolean().default(true) }))
    .mutation(async ({ ctx, input }) => {
      await ctx.db.update(slackMembers).set({ ignored: input.ignored ? 1 : 0 }).where(eq(slackMembers.userId, input.slackUserId))
      return { ok: true }
    }),

  /** The person's Slack identity, for the person page. */
  memberForPerson: protectedProcedure
    .input(z.object({ personId: z.string().min(1) }))
    .query(async ({ ctx, input }) => {
      const [row] = await ctx.db
        .select({ userId: personExternalIds.externalId, displayName: personExternalIds.displayName })
        .from(personExternalIds)
        .where(and(eq(personExternalIds.provider, 'slack'), eq(personExternalIds.personId, input.personId)))
        .limit(1)
      return row ?? null
    }),

  /** Returns whether there is an active Slack connection. */
  getConnection: protectedProcedure.query(async ({ ctx }) => {
    const conn = await getActiveConnection(ctx.db)
    if (!conn) return { connected: false }
    return { connected: true, teamId: conn.teamId, teamName: conn.teamName, scopes: conn.scopes }
  }),

  /** Revokes the Slack token and marks the connection as disconnected. */
  disconnect: protectedProcedure.mutation(async ({ ctx }) => {
    await revokeConnection(ctx.db)
    return { ok: true }
  }),

  /** Lists all known channels (from last sync). Triggers a background re-sync. */
  listChannels: protectedProcedure.query(async ({ ctx }) => {
    // Background sync — non-blocking
    syncChannels(ctx.db).catch(() => {})
    const rows = (await ctx.db
      .select()
      .from(slackChannels)
      .orderBy(slackChannels.name)) as SlackChannel[]
    // Message count over the last 7 days, for the groups list.
    const since = Date.now() - 7 * 86_400_000
    const countRows = (await ctx.db
      .select({ channelId: slackMessages.channelId, n: sql<number>`count(*)` })
      .from(slackMessages)
      .where(gte(slackMessages.ts, since))
      .groupBy(slackMessages.channelId)) as { channelId: string; n: number }[]
    const counts = new Map(countRows.map((r) => [r.channelId, Number(r.n)]))
    const projectRows = (await ctx.db.select({ id: projects.id, name: projects.name }).from(projects)) as { id: string; name: string }[]
    const projectNames = new Map(projectRows.map((p) => [p.id, p.name]))
    // Most recently active first; never-active ones keep name order.
    return rows
      .map((r) => ({
        ...r,
        messagesLast7d: counts.get(r.channelId) ?? 0,
        projectName: r.projectId ? projectNames.get(r.projectId) ?? null : null,
      }))
      .sort((a, b) => (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0))
  }),

  /** Updates channel settings (enabled, FOMO config, keywords, project). */
  updateChannel: protectedProcedure
    .input(
      z.object({
        channelId: z.string().min(1),
        enabled: z.boolean().optional(),
        fomoEnabled: z.boolean().optional(),
        fomoThreshold: z.number().int().min(2).max(500).optional(),
        fomoWindowMinutes: z.number().int().min(1).max(60).optional(),
        keywords: z.array(z.string()).optional(),
        priority: z.number().int().min(0).max(3).optional(),
        /** A project id assigns the channel to it, null clears it. Only for kind = 'channel'. */
        projectId: z.string().min(1).nullable().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const now = new Date().toISOString()
      const patch: Partial<typeof slackChannels.$inferInsert> = { updatedAt: now }
      if (input.projectId !== undefined) {
        if (input.projectId !== null) {
          const [channel] = await ctx.db
            .select({ kind: slackChannels.kind })
            .from(slackChannels)
            .where(eq(slackChannels.channelId, input.channelId))
            .limit(1)
          if (!channel) throw new TRPCError({ code: 'NOT_FOUND', message: 'Channel not found' })
          if (channel.kind !== 'channel') {
            throw new TRPCError({ code: 'BAD_REQUEST', message: 'Only channels can be assigned to a project, not DMs or group DMs' })
          }
          const [project] = await ctx.db.select({ id: projects.id }).from(projects).where(eq(projects.id, input.projectId)).limit(1)
          if (!project) throw new TRPCError({ code: 'NOT_FOUND', message: 'Project not found' })
        }
        patch.projectId = input.projectId
      }
      if (input.priority !== undefined) patch.priority = input.priority
      if (input.enabled !== undefined) patch.enabled = input.enabled ? 1 : 0
      if (input.fomoEnabled !== undefined) patch.fomoEnabled = input.fomoEnabled ? 1 : 0
      if (input.fomoThreshold !== undefined) patch.fomoThreshold = input.fomoThreshold
      if (input.fomoWindowMinutes !== undefined) patch.fomoWindowMinutes = input.fomoWindowMinutes
      if (input.keywords !== undefined) patch.keywords = JSON.stringify(input.keywords)

      await ctx.db.update(slackChannels).set(patch).where(eq(slackChannels.channelId, input.channelId))
      const [updated] = await ctx.db
        .select()
        .from(slackChannels)
        .where(eq(slackChannels.channelId, input.channelId))
        .limit(1)
      return updated
    }),

  /** Name-based project suggestions for enabled channels with no project. Read-only; nothing is assigned. */
  suggestChannelProjects: protectedProcedure.query(async ({ ctx }) => {
    const channels = (await ctx.db
      .select()
      .from(slackChannels)
      .where(and(eq(slackChannels.kind, 'channel'), sql`${slackChannels.enabled} = 1`))) as SlackChannel[]
    const projectRows = (await ctx.db.select({ id: projects.id, name: projects.name }).from(projects)) as { id: string; name: string }[]
    const out: { channelId: string; projectId: string; projectName: string; score: number }[] = []
    for (const channel of channels) {
      if (channel.projectId) continue
      let dismissed: string[] = []
      try {
        const parsed: unknown = JSON.parse(channel.dismissedProjectIds || '[]')
        if (Array.isArray(parsed)) dismissed = parsed.filter((v): v is string => typeof v === 'string')
      } catch {
        dismissed = []
      }
      const match = matchChannelToProject(channel.name, projectRows, dismissed)
      if (match) out.push({ channelId: channel.channelId, ...match })
    }
    return out
  }),

  /** Remembers that a suggested project was rejected for a channel, so it is not suggested again. */
  dismissChannelProjectSuggestion: protectedProcedure
    .input(z.object({ channelId: z.string().min(1), projectId: z.string().min(1) }))
    .mutation(async ({ ctx, input }) => {
      const [channel] = await ctx.db
        .select({ dismissedProjectIds: slackChannels.dismissedProjectIds })
        .from(slackChannels)
        .where(eq(slackChannels.channelId, input.channelId))
        .limit(1)
      if (!channel) throw new TRPCError({ code: 'NOT_FOUND', message: 'Channel not found' })
      let dismissed: string[] = []
      try {
        const parsed: unknown = JSON.parse(channel.dismissedProjectIds || '[]')
        if (Array.isArray(parsed)) dismissed = parsed.filter((v): v is string => typeof v === 'string')
      } catch {
        dismissed = []
      }
      if (!dismissed.includes(input.projectId)) dismissed.push(input.projectId)
      await ctx.db
        .update(slackChannels)
        .set({ dismissedProjectIds: JSON.stringify(dismissed), updatedAt: new Date().toISOString() })
        .where(eq(slackChannels.channelId, input.channelId))
      return { ok: true as const }
    }),

  /** Syncs workspace members to person_external_ids by email. */
  syncUsers: protectedProcedure.mutation(async ({ ctx }) => {
    const synced = await syncSlackUsers(ctx.db)
    return { synced }
  }),

  /** Triggers a background channel list refresh from Slack API. */
  syncChannels: protectedProcedure.mutation(async ({ ctx }) => {
    await syncChannels(ctx.db)
    return { ok: true }
  }),

  /**
   * Stored Slack messages for Hugo's `get_slack_activity` tool: raw rows, newest first,
   * narrowed by channel / sender / text. No model call here; the agent writes the answer.
   */
  forTool: protectedProcedure
    .input(
      z.object({
        channel: z.string().optional(),
        person: z.string().optional(),
        query: z.string().optional(),
        hours: z.number().min(1).max(24 * 30).default(24),
        limit: z.number().int().min(1).max(150).default(60),
      }).optional(),
    )
    .query(async ({ ctx, input }) => {
      const hours = input?.hours ?? 24
      const limit = input?.limit ?? 60
      const sinceMs = Date.now() - hours * 3600_000

      const [channels, selfRows] = await Promise.all([
        ctx.db
          .select({ channelId: slackChannels.channelId, name: slackChannels.name, kind: slackChannels.kind, memberNames: slackChannels.memberNames })
          .from(slackChannels),
        ctx.db.select({ userId: slackMembers.userId }).from(slackMembers).where(sql`${slackMembers.isSelf} = 1`),
      ])
      const selfIds = new Set(selfRows.map((r) => r.userId))
      const labelOf = (c: (typeof channels)[number]): string => {
        if (c.kind === 'channel') return `#${c.name}`
        let names: string[] = []
        try { names = JSON.parse(c.memberNames ?? '[]') as string[] } catch { /* keep the stored name */ }
        return names.length > 0 ? `DM: ${names.join(', ')}` : `DM: ${c.name}`
      }
      const byId = new Map(channels.map((c) => [c.channelId, { label: labelOf(c), kind: c.kind }]))

      const rows = await ctx.db
        .select({
          channelId: slackMessages.channelId,
          userId: slackMessages.userId,
          userName: slackMessages.userName,
          text: slackMessages.text,
          ts: slackMessages.ts,
          threadTs: slackMessages.threadTs,
          slackTs: slackMessages.slackTs,
        })
        .from(slackMessages)
        .where(and(gte(slackMessages.ts, sinceMs), sql`${slackMessages.deleted} = 0`))
        .orderBy(desc(slackMessages.ts))
        .limit(3000)

      const channelQ = input?.channel?.trim().replace(/^#/, '').toLowerCase()
      const personQ = input?.person?.trim().toLowerCase()
      const textQ = input?.query?.trim().toLowerCase()
      const matched = rows.filter((r) => {
        const label = byId.get(r.channelId)?.label.toLowerCase() ?? r.channelId.toLowerCase()
        if (channelQ && !label.includes(channelQ)) return false
        if (personQ && !r.userName.toLowerCase().includes(personQ) && !(byId.get(r.channelId)?.kind !== 'channel' && label.includes(personQ))) return false
        if (textQ && !r.text.toLowerCase().includes(textQ)) return false
        return true
      })

      const perChannel = new Map<string, { channel: string; kind: string; count: number; lastAt: string }>()
      for (const r of matched) {
        const meta = byId.get(r.channelId) ?? { label: r.channelId, kind: 'channel' }
        const cur = perChannel.get(r.channelId)
        if (cur) cur.count += 1
        else perChannel.set(r.channelId, { channel: meta.label, kind: meta.kind, count: 1, lastAt: new Date(r.ts).toISOString() })
      }

      return {
        hasData: channels.length > 0,
        windowHours: hours,
        total: matched.length,
        truncated: matched.length > limit,
        channels: [...perChannel.values()].sort((a, b) => b.count - a.count),
        messages: matched.slice(0, limit).map((r) => ({
          channel: byId.get(r.channelId)?.label ?? r.channelId,
          from: selfIds.has(r.userId) ? 'אני (the owner)' : r.userName,
          fromOwner: selfIds.has(r.userId),
          at: new Date(r.ts).toISOString(),
          inThread: !!r.threadTs && r.threadTs !== r.slackTs,
          text: r.text.length > 500 ? `${r.text.slice(0, 500)}…` : r.text,
        })),
      }
    }),
})
