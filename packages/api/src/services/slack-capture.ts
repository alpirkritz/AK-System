/**
 * Slack capture status: how many Slack messages with one person were stored, and the bridge's
 * heartbeat. Counts only. docs/specs/slack-capture-indicator.md
 */
import { and, eq, gte, inArray, max, or, sql } from 'drizzle-orm'
import { personExternalIds, slackChannels, slackMembers, slackMessages, type getDb } from '@ak-system/database'

type Db = ReturnType<typeof getDb>

export const SLACK_CAPTURE_WINDOW_DAYS = 30
/** The bridge runs every 15 min; four missed runs and the card says it is stale. */
export const SLACK_STALE_AFTER_MS = 60 * 60 * 1000

export interface SlackPersonCapture {
  /** Any Slack member has ever been synced, i.e. the bridge is in use */
  active: boolean
  linked: boolean
  count: number
  dmCount: number
  otherCount: number
  lastMessageAt: number | null
  windowDays: number
  /** Latest messages, newest first — shown on the person card like WhatsApp (slack-ec2-sync-whatsapp-parity) */
  snippets: SlackSnippet[]
}

export interface SlackSnippet {
  id: string
  channelId: string
  /** `#name` for a channel, the other people's names for a DM / group DM */
  channelLabel: string
  kind: 'dm' | 'group_dm' | 'channel'
  senderName: string
  fromMe: boolean
  text: string
  ts: number
}

export const SLACK_SNIPPET_LIMIT = 12

/**
 * DMs with the person count in both directions; group DMs and channels count only the person's
 * own messages (the rest is other people talking). The same set feeds the card's snippets.
 */
export async function slackCaptureForPerson(db: Db, personId: string, now = Date.now()): Promise<SlackPersonCapture> {
  const [{ members }] = await db.select({ members: sql<number>`count(*)` }).from(slackMembers)
  const empty = { count: 0, dmCount: 0, otherCount: 0, lastMessageAt: null, windowDays: SLACK_CAPTURE_WINDOW_DAYS, snippets: [] }
  if (Number(members) === 0) return { active: false, linked: false, ...empty }

  const links = await db
    .select({ userId: personExternalIds.externalId })
    .from(personExternalIds)
    .where(and(eq(personExternalIds.personId, personId), eq(personExternalIds.provider, 'slack')))
  const userIds = links.map((l) => l.userId)
  if (userIds.length === 0) return { active: true, linked: false, ...empty }

  const since = now - SLACK_CAPTURE_WINDOW_DAYS * 86_400_000
  const dmChannels = (await db
    .select({ channelId: slackChannels.channelId, memberIds: slackChannels.memberIds })
    .from(slackChannels)
    .where(eq(slackChannels.kind, 'dm')))
    .filter((c) => {
      try {
        const ids = JSON.parse(c.memberIds || '[]') as unknown
        return Array.isArray(ids) && ids.some((id) => userIds.includes(String(id)))
      } catch {
        return false
      }
    })
    .map((c) => c.channelId)
  const dmSet = new Set(dmChannels)

  const rows = await db
    .select({
      id: slackMessages.id,
      channelId: slackMessages.channelId,
      userId: slackMessages.userId,
      userName: slackMessages.userName,
      text: slackMessages.text,
      ts: slackMessages.ts,
    })
    .from(slackMessages)
    .where(
      and(
        eq(slackMessages.deleted, false),
        gte(slackMessages.ts, since),
        dmChannels.length > 0
          ? or(inArray(slackMessages.channelId, dmChannels), inArray(slackMessages.userId, userIds))
          : inArray(slackMessages.userId, userIds),
      ),
    )
  let dmCount = 0
  let otherCount = 0
  let lastMessageAt: number | null = null
  for (const r of rows) {
    if (dmSet.has(r.channelId)) dmCount++
    else otherCount++
    if (lastMessageAt == null || r.ts > lastMessageAt) lastMessageAt = r.ts
  }

  const latest = [...rows].sort((a, b) => b.ts - a.ts).slice(0, SLACK_SNIPPET_LIMIT)
  const channelIds = [...new Set(latest.map((r) => r.channelId))]
  const channelRows = channelIds.length
    ? await db
      .select({ channelId: slackChannels.channelId, name: slackChannels.name, kind: slackChannels.kind })
      .from(slackChannels)
      .where(inArray(slackChannels.channelId, channelIds))
    : []
  const channelById = new Map<string, { channelId: string; name: string; kind: string }>(
    (channelRows as { channelId: string; name: string; kind: string }[]).map((c) => [c.channelId, c]),
  )
  const selfIds = new Set(
    (await db.select({ userId: slackMembers.userId }).from(slackMembers).where(sql`${slackMembers.isSelf} = 1`)).map((m) => m.userId),
  )
  const snippets: SlackSnippet[] = latest.map((r) => {
    const c = channelById.get(r.channelId)
    const kind = (c?.kind === 'dm' || c?.kind === 'group_dm' ? c.kind : 'channel') as SlackSnippet['kind']
    return {
      id: r.id,
      channelId: r.channelId,
      channelLabel: c ? (kind === 'channel' ? `#${c.name}` : c.name) : r.channelId,
      kind,
      senderName: r.userName,
      fromMe: selfIds.has(r.userId),
      text: r.text.length > 400 ? `${r.text.slice(0, 400)}…` : r.text,
      ts: r.ts,
    }
  })
  return { active: true, linked: true, count: dmCount + otherCount, dmCount, otherCount, lastMessageAt, windowDays: SLACK_CAPTURE_WINDOW_DAYS, snippets }
}

export interface SlackBridgeStatus {
  active: boolean
  /** Last time the bridge delivered anything, even with zero new messages: it re-posts the member list every run */
  lastHeartbeatAt: string | null
  lastMessageTs: number | null
  messagesLast24h: number
  stale: boolean
}

export async function slackBridgeStatus(db: Db, now = Date.now()): Promise<SlackBridgeStatus> {
  const [beat] = await db.select({ at: max(slackMembers.updatedAt) }).from(slackMembers)
  const [last] = await db.select({ ts: max(slackMessages.ts) }).from(slackMessages)
  const [day] = await db
    .select({ n: sql<number>`count(*)` })
    .from(slackMessages)
    .where(and(eq(slackMessages.deleted, false), gte(slackMessages.ts, now - 86_400_000)))
  const lastHeartbeatAt = beat?.at ?? null
  return {
    active: lastHeartbeatAt != null,
    lastHeartbeatAt,
    lastMessageTs: last?.ts ?? null,
    messagesLast24h: Number(day?.n ?? 0),
    stale: lastHeartbeatAt != null && now - new Date(lastHeartbeatAt).getTime() > SLACK_STALE_AFTER_MS,
  }
}
