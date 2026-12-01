/**
 * Slack from EC2 through Alpir's own web session (docs/specs/slack-ec2-sync-whatsapp-parity.md).
 *
 * The session (sso_connections, kept alive by connectors-refresh) cannot enumerate the org on
 * Enterprise Grid, but `client.counts` lists the owner's own conversations with their latest ts.
 * Per run: list → register new conversations (conversations.info) → pull history since each
 * conversation's cursor (plus thread replies) → store through `ingestSlackMessage`, which is
 * idempotent on channel + ts, so the Mac cache bridge can keep running alongside.
 */
import { eq, inArray } from 'drizzle-orm'
import { slackChannels, slackMembers, userSettings, type getDb, type SlackChannel, type SlackMember } from '@ak-system/database'
import { withSlack } from './slack-api'
import { ingestSlackMessage } from './slack'
import { autoLinkMember, slackMemberName } from './slack-cache-ingest'
import { isBroadChannel, plainSlackText } from './slack-text'
import { markSourceFailed, markSourceOk } from './harness-sources'
import {
  authTest,
  clientCounts,
  conversationHistory,
  conversationInfo,
  conversationReplies,
  usersInfo,
  type SlackConversationInfo,
  type SlackHistoryMessage,
  type SlackUserProfile,
} from './slack-user-client'
import type { SlackCreds } from './slack-token'

type Db = ReturnType<typeof getDb>
type Kind = 'channel' | 'dm' | 'group_dm'

/** First pull of a conversation goes back this far (= message retention). */
export const SLACK_BACKFILL_DAYS = 30
/** Re-read recent history so new replies on recent threads are caught. */
export const SLACK_THREAD_LOOKBACK_DAYS = 3
/** Slack API calls per run; tier-3 methods allow ~50/min, the cron runs every 15 min. */
export const SLACK_SYNC_CALL_BUDGET = 400
const HISTORY_PAGE = 200
const MAX_PAGES_PER_CONVERSATION = 10
/** Member profiles are refreshed at most this often. */
const PROFILE_TTL_MS = 7 * 86_400_000
/** Message subtypes that are real speech; every other subtype (joins, topic changes, bots) is skipped. */
const SPEECH_SUBTYPES = new Set(['thread_broadcast', 'file_share', 'me_message'])
const SETTINGS_ID = 'default'

/** The Slack calls the sync makes — injectable so tests run without a network. */
export interface SlackSyncClient {
  authTest(): Promise<{ user_id: string; team_id: string; enterprise_id?: string }>
  counts(): Promise<{ channels?: CountsEntry[]; ims?: CountsEntry[]; mpims?: CountsEntry[] }>
  info(channel: string): Promise<SlackConversationInfo>
  history(channel: string, opts: { oldest?: string; cursor?: string; limit?: number }): Promise<{ messages: SlackHistoryMessage[]; has_more?: boolean; response_metadata?: { next_cursor?: string } }>
  replies(channel: string, ts: string, opts: { oldest?: string; cursor?: string }): Promise<{ messages: SlackHistoryMessage[]; has_more?: boolean; response_metadata?: { next_cursor?: string } }>
  user(userId: string): Promise<SlackUserProfile>
}

interface CountsEntry {
  id: string
  latest?: string
}

export interface SlackSyncResult {
  conversations: number
  newConversations: number
  pulled: number
  stored: number
  members: number
  linked: number
  /** True when the call budget ran out; the rest continues next run. */
  capped: boolean
  watchDefaultsApplied: boolean
  errors: string[]
}

export function sessionClient(creds: SlackCreds): SlackSyncClient {
  return {
    authTest: () => authTest(creds),
    counts: () => clientCounts(creds),
    info: async (channel) => (await conversationInfo(creds, channel)).channel,
    history: (channel, opts) => conversationHistory(creds, channel, { limit: opts.limit ?? HISTORY_PAGE, oldest: opts.oldest, cursor: opts.cursor }),
    replies: (channel, ts, opts) => conversationReplies(creds, channel, ts, opts),
    user: async (userId) => (await usersInfo(creds, userId)).user,
  }
}

function tsNum(ts: string | null | undefined): number {
  const n = ts ? parseFloat(ts) : 0
  return Number.isFinite(n) ? n : 0
}

function maxTs(a: string | null | undefined, b: string | null | undefined): string | null {
  if (!a) return b ?? null
  if (!b) return a
  return tsNum(b) > tsNum(a) ? b : a
}

class Budget {
  constructor(public left: number) {}
  take(): boolean {
    if (this.left <= 0) return false
    this.left--
    return true
  }
}

export async function runSlackEc2Sync(
  db: Db,
  deps: { client?: SlackSyncClient; now?: number; budget?: number } = {},
): Promise<SlackSyncResult> {
  if (deps.client) return syncWithClient(db, deps.client, deps)
  return withSlack((creds) => syncWithClient(db, sessionClient(creds), deps))
}

async function syncWithClient(
  db: Db,
  client: SlackSyncClient,
  deps: { now?: number; budget?: number },
): Promise<SlackSyncResult> {
  const now = deps.now ?? Date.now()
  const nowIso = new Date(now).toISOString()
  const budget = new Budget(deps.budget ?? SLACK_SYNC_CALL_BUDGET)
  const result: SlackSyncResult = {
    conversations: 0,
    newConversations: 0,
    pulled: 0,
    stored: 0,
    members: 0,
    linked: 0,
    capped: false,
    watchDefaultsApplied: false,
    errors: [],
  }

  // ── Who am I, which team id do existing rows use ───────────────────────────
  budget.take()
  const me = await client.authTest()
  const selfId = me.user_id
  const [existingMember] = await db.select({ teamId: slackMembers.teamId }).from(slackMembers).limit(1)
  // The cache bridge keys People links on the Grid enterprise id; keep using whatever is stored.
  const teamId = existingMember?.teamId ?? me.enterprise_id ?? me.team_id

  // ── Members: cached profiles, fetched on demand ────────────────────────────
  const memberRows = (await db.select().from(slackMembers)) as SlackMember[]
  const members = new Map<string, SlackMember>(memberRows.map((m) => [m.userId, m]))

  async function ensureMember(userId: string, hint?: { real_name?: string; display_name?: string }): Promise<string> {
    const cached = members.get(userId)
    const fresh = cached?.profileFetchedAt && now - Date.parse(cached.profileFetchedAt) < PROFILE_TTL_MS
    if (cached && (fresh || !budget.take())) return slackMemberName(cached)
    if (!cached && !budget.take()) {
      if (!hint) return userId
      return hint.real_name || hint.display_name || userId
    }
    let profile: SlackUserProfile | null = null
    try {
      profile = await client.user(userId)
    } catch (err) {
      result.errors.push(`users.info ${userId}: ${errText(err)}`)
    }
    const values = {
      teamId,
      realName: profile?.profile?.real_name || profile?.real_name || cached?.realName || hint?.real_name || null,
      displayName: profile?.profile?.display_name || cached?.displayName || hint?.display_name || null,
      email: profile?.profile?.email ?? cached?.email ?? null,
      title: profile?.profile?.title ?? cached?.title ?? null,
      isSelf: userId === selfId ? 1 : 0,
      profileFetchedAt: profile ? nowIso : cached?.profileFetchedAt ?? null,
      updatedAt: nowIso,
    }
    await db
      .insert(slackMembers)
      .values({ userId, ignored: 0, ...values })
      .onConflictDoUpdate({ target: slackMembers.userId, set: values })
    const row = { ...(cached ?? { userId, ignored: 0 }), userId, ...values } as unknown as SlackMember
    members.set(userId, row)
    result.members++
    if (profile?.is_bot) return slackMemberName(row)
    if (
      await autoLinkMember(db, teamId, {
        userId,
        realName: values.realName,
        displayName: values.displayName,
        email: values.email,
        title: values.title,
        isSelf: values.isSelf === 1,
      })
    ) {
      result.linked++
    }
    return slackMemberName(row)
  }
  const nameOf = (id: string) => (members.get(id) ? slackMemberName(members.get(id)!) : '')

  async function storeMessage(channelId: string, msg: SlackHistoryMessage): Promise<boolean> {
    if (msg.subtype && !SPEECH_SUBTYPES.has(msg.subtype)) return false
    if (!msg.user || msg.bot_id) return false
    const author = await ensureMember(msg.user, msg.user_profile)
    for (const m of (msg.text ?? '').matchAll(/<@([UW][A-Z0-9]+)/g)) if (!members.has(m[1])) await ensureMember(m[1])
    const text = plainSlackText(msg.text ?? '', nameOf)
    const r = await ingestSlackMessage(
      db,
      { type: 'message', channel: channelId, user: msg.user, username: author, text, ts: msg.ts, thread_ts: msg.thread_ts, edited: msg.edited },
      teamId,
    )
    return r.stored
  }

  await ensureMember(selfId)

  // ── Conversations ──────────────────────────────────────────────────────────
  budget.take()
  const counts = await client.counts()
  const listed: { id: string; kind: Kind; latest: string | null }[] = [
    ...(counts.ims ?? []).map((c) => ({ id: c.id, kind: 'dm' as const, latest: c.latest ?? null })),
    ...(counts.mpims ?? []).map((c) => ({ id: c.id, kind: 'group_dm' as const, latest: c.latest ?? null })),
    ...(counts.channels ?? []).map((c) => ({ id: c.id, kind: 'channel' as const, latest: c.latest ?? null })),
  ]
  result.conversations = listed.length

  const [settings] = await db.select({ watchAt: userSettings.slackWatchDefaultsAt }).from(userSettings).where(eq(userSettings.id, SETTINGS_ID)).limit(1)
  const applyWatchDefaults = !settings?.watchAt

  const ids = listed.map((c) => c.id)
  const stored = new Map<string, SlackChannel>(
    ((ids.length ? await db.select().from(slackChannels).where(inArray(slackChannels.channelId, ids)) : []) as SlackChannel[]).map((r) => [r.channelId, r]),
  )

  let watchPassComplete = applyWatchDefaults
  for (const conv of listed) {
    const row = stored.get(conv.id)
    const lastActivityAt = conv.latest ? Math.round(tsNum(conv.latest) * 1000) : null
    // A channel's watch default needs is_general, so the one-shot pass reads info for existing channels too.
    const needsInfo = !row || (applyWatchDefaults && conv.kind === 'channel')
    if (!needsInfo) {
      if (lastActivityAt && lastActivityAt !== row.lastActivityAt) {
        await db.update(slackChannels).set({ lastActivityAt }).where(eq(slackChannels.channelId, conv.id))
        row.lastActivityAt = lastActivityAt
      }
      continue
    }
    if (!budget.take()) {
      result.capped = true
      watchPassComplete = false
      continue
    }
    let info: SlackConversationInfo
    try {
      info = await client.info(conv.id)
    } catch (err) {
      result.errors.push(`conversations.info ${conv.id}: ${errText(err)}`)
      watchPassComplete = false
      continue
    }
    if (info.is_archived) continue
    const kind: Kind = info.is_im ? 'dm' : info.is_mpim ? 'group_dm' : conv.kind
    let memberIds: string[] = []
    if (kind === 'dm' && info.user) memberIds = [info.user]
    else if (kind === 'group_dm') memberIds = (info.members ?? []).filter((id) => id !== selfId)
    const memberNames: string[] = []
    for (const id of memberIds) memberNames.push(await ensureMember(id))
    const name =
      kind === 'dm' ? memberNames[0] || info.name || conv.id
        : kind === 'group_dm' ? memberNames.join(', ') || info.name || conv.id
          : info.name || conv.id
    const broad = kind === 'channel' && isBroadChannel(info.name, info.is_general)
    const common = {
      teamId,
      name,
      kind,
      isPrivate: kind !== 'channel' || info.is_private ? 1 : 0,
      memberIds: JSON.stringify(memberIds),
      memberNames: JSON.stringify(memberNames),
      lastActivityAt,
      updatedAt: nowIso,
    }
    if (row) {
      const patch: Partial<typeof slackChannels.$inferInsert> = { ...common }
      if (applyWatchDefaults && kind === 'channel') patch.enabled = broad ? 0 : 1
      await db.update(slackChannels).set(patch).where(eq(slackChannels.channelId, conv.id))
      stored.set(conv.id, { ...row, ...patch } as SlackChannel)
    } else {
      result.newConversations++
      const values = {
        id: `sc_${conv.id}`,
        channelId: conv.id,
        enabled: broad ? 0 : 1,
        ...common,
      }
      await db.insert(slackChannels).values(values).onConflictDoNothing()
      const [inserted] = await db.select().from(slackChannels).where(eq(slackChannels.channelId, conv.id))
      if (inserted) stored.set(conv.id, inserted as SlackChannel)
    }
  }
  if (applyWatchDefaults && watchPassComplete) {
    await stampSettings(db, { slackWatchDefaultsAt: nowIso })
    result.watchDefaultsApplied = true
  }

  // ── Messages: newest-active conversations first ────────────────────────────
  const backfillFrom = (now - SLACK_BACKFILL_DAYS * 86_400_000) / 1000
  const lookback = (now - SLACK_THREAD_LOOKBACK_DAYS * 86_400_000) / 1000
  const order = [...listed].sort((a, b) => tsNum(b.latest) - tsNum(a.latest))
  for (const conv of order) {
    const row = stored.get(conv.id)
    if (!row?.enabled) continue
    const cursor = row.lastSyncedTs
    const recentlyActive = conv.latest && tsNum(conv.latest) > lookback
    if (cursor && !recentlyActive && conv.latest && tsNum(conv.latest) <= tsNum(cursor)) continue
    // From the cursor, but re-read the lookback window so replies on recent threads land too.
    const oldestNum = cursor ? Math.min(tsNum(cursor), lookback) : backfillFrom
    const oldest = Math.max(oldestNum, backfillFrom).toFixed(6)
    let newest = cursor ?? null
    let page: string | undefined
    let pages = 0
    let ok = true
    do {
      if (!budget.take()) {
        result.capped = true
        ok = false
        break
      }
      let res: Awaited<ReturnType<SlackSyncClient['history']>>
      try {
        res = await client.history(conv.id, { oldest, cursor: page, limit: HISTORY_PAGE })
      } catch (err) {
        result.errors.push(`conversations.history ${conv.id}: ${errText(err)}`)
        ok = false
        break
      }
      result.pulled++
      for (const msg of res.messages) {
        newest = maxTs(newest, msg.ts)
        if (await storeMessage(conv.id, msg)) result.stored++
        const hasNewReplies = (msg.reply_count ?? 0) > 0 && (!cursor || tsNum(msg.latest_reply) > tsNum(cursor))
        if (hasNewReplies) {
          if (!budget.take()) {
            result.capped = true
            ok = false
            break
          }
          try {
            const replies = await client.replies(conv.id, msg.ts, { oldest: cursor && tsNum(cursor) > tsNum(msg.ts) ? cursor : undefined })
            for (const r of replies.messages) {
              if (r.ts === msg.ts) continue
              newest = maxTs(newest, r.ts)
              if (await storeMessage(conv.id, r)) result.stored++
            }
          } catch (err) {
            result.errors.push(`conversations.replies ${conv.id}: ${errText(err)}`)
          }
        }
      }
      page = res.has_more ? res.response_metadata?.next_cursor || undefined : undefined
      pages++
    } while (ok && page && pages < MAX_PAGES_PER_CONVERSATION)

    // Advance the cursor only after a complete pull, so a capped run resumes where it stopped.
    if (ok && newest && newest !== cursor) {
      await db.update(slackChannels).set({ lastSyncedTs: newest }).where(eq(slackChannels.channelId, conv.id))
    }
    if (result.capped) break
  }

  return result
}

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

async function stampSettings(db: Db, patch: Partial<typeof userSettings.$inferInsert>): Promise<void> {
  const nowIso = new Date().toISOString()
  const [row] = await db.select({ id: userSettings.id }).from(userSettings).where(eq(userSettings.id, SETTINGS_ID)).limit(1)
  if (row) await db.update(userSettings).set(patch).where(eq(userSettings.id, SETTINGS_ID))
  else await db.insert(userSettings).values({ id: SETTINGS_ID, updatedAt: nowIso, ...patch })
}

export interface SlackSyncStatus {
  lastRunAt: string | null
  lastResult: (Partial<SlackSyncResult> & { error?: string }) | null
}

export async function getSlackSyncStatus(db: Db): Promise<SlackSyncStatus> {
  const [row] = await db
    .select({ at: userSettings.slackSyncLastRunAt, result: userSettings.slackSyncLastResult })
    .from(userSettings)
    .where(eq(userSettings.id, SETTINGS_ID))
    .limit(1)
  let lastResult: SlackSyncStatus['lastResult'] = null
  try {
    lastResult = row?.result ? JSON.parse(row.result) : null
  } catch {
    lastResult = null
  }
  return { lastRunAt: row?.at ?? null, lastResult }
}

/** Cron/tRPC entry: run, record the result, and keep the harness source status honest. */
export async function runAndRecordSlackSync(db: Db, deps: Parameters<typeof runSlackEc2Sync>[1] = {}): Promise<SlackSyncResult | { error: string }> {
  try {
    const result = await runSlackEc2Sync(db, deps)
    await stampSettings(db, { slackSyncLastRunAt: new Date().toISOString(), slackSyncLastResult: JSON.stringify({ ...result, errors: result.errors.slice(0, 10) }) })
    await markSourceOk(db, 'slack')
    return result
  } catch (err) {
    const error = errText(err)
    await stampSettings(db, { slackSyncLastRunAt: new Date().toISOString(), slackSyncLastResult: JSON.stringify({ error }) })
    await markSourceFailed(db, 'slack', error)
    return { error }
  }
}
