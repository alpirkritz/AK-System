/**
 * On-demand insight for one Slack conversation (channel, group DM or DM): summary | topics | style —
 * the same three modes as WhatsApp group insights. docs/specs/slack-ec2-sync-whatsapp-parity.md
 */
import { and, asc, eq, gte, lte, sql } from 'drizzle-orm'
import { agentCache, chatMessages, slackChannels, slackMembers, slackMessages, type getDb } from '@ak-system/database'
import { resolveWhatsappTimeWindow, type WhatsappTimeWindowInput } from '../lib/whatsapp-time-window'
import { generateGroupInsight } from './whatsapp-insights'

type Db = ReturnType<typeof getDb>
export type SlackInsightMode = 'summary' | 'topics' | 'style'

const CACHE_TTL_MS = 10 * 60 * 1000

export interface SlackGroupInsightResult {
  text: string
  messageCount: number
  mode: SlackInsightMode
  rangeLabel: string
  cached: boolean
}

export async function slackGroupInsight(
  db: Db,
  input: { channelId: string; mode: SlackInsightMode } & WhatsappTimeWindowInput,
  deps: { generate?: typeof generateGroupInsight; now?: number } = {},
): Promise<SlackGroupInsightResult> {
  const now = deps.now ?? Date.now()
  const range = resolveWhatsappTimeWindow({ window: input.window, sinceHour: input.sinceHour, untilHour: input.untilHour }, now)
  const [channel] = (await db
    .select({ name: slackChannels.name, kind: slackChannels.kind })
    .from(slackChannels)
    .where(eq(slackChannels.channelId, input.channelId))
    .limit(1)) as { name: string; kind: string }[]
  if (!channel) throw new Error('השיחה לא נמצאה')
  const displayName = channel.kind === 'channel' ? `#${channel.name}` : channel.name

  const selfIds = new Set(
    ((await db.select({ userId: slackMembers.userId }).from(slackMembers).where(sql`${slackMembers.isSelf} = 1`)) as { userId: string }[]).map((r) => r.userId),
  )
  const rows = (await db
    .select({ userId: slackMessages.userId, userName: slackMessages.userName, text: slackMessages.text, ts: slackMessages.ts })
    .from(slackMessages)
    .where(
      and(
        eq(slackMessages.channelId, input.channelId),
        gte(slackMessages.ts, range.sinceMs),
        lte(slackMessages.ts, range.untilMs),
        sql`${slackMessages.deleted} = 0`,
      ),
    )
    .orderBy(asc(slackMessages.ts))) as { userId: string; userName: string; text: string; ts: number }[]
  const messages = rows.map((r) => ({ senderName: selfIds.has(r.userId) ? 'אני' : r.userName, text: r.text, ts: r.ts }))

  const cacheKey = `slack_insight:${input.channelId}:${input.mode}:${range.sinceMs}:${range.untilMs}`
  const [hit] = (await db.select().from(agentCache).where(eq(agentCache.key, cacheKey)).limit(1)) as { value: string; expiresAt: string }[]
  let body: string
  let cached = false
  if (hit && new Date(hit.expiresAt).getTime() > now) {
    body = (JSON.parse(hit.value) as { text: string }).text
    cached = true
  } else {
    body = await (deps.generate ?? generateGroupInsight)(displayName, messages, input.mode, range.rangeLabel, 'slack')
    const value = JSON.stringify({ text: body })
    const expiresAt = new Date(now + CACHE_TTL_MS).toISOString()
    const createdAt = new Date(now).toISOString()
    try {
      if (hit) await db.update(agentCache).set({ value, expiresAt, createdAt }).where(eq(agentCache.key, cacheKey))
      else await db.insert(agentCache).values({ key: cacheKey, value, expiresAt, createdAt })
    } catch (err) {
      console.warn('[slack.insights.forGroup] cache write failed:', err)
    }
  }

  const title =
    input.mode === 'style' ? `🔎 תובנות — ${displayName}` : input.mode === 'topics' ? `💬 על מה מדברים — ${displayName}` : `📋 סיכום שיחה — ${displayName}`
  const text = `${title} · ${range.rangeLabel}\n\n${body}`.slice(0, 65000)
  if (messages.length > 0 && !cached) {
    try {
      await db.insert(chatMessages).values({
        id: `msg_${now}_${Math.random().toString(36).slice(2, 7)}`,
        role: 'assistant',
        content: text,
        source: 'slack',
        createdAt: new Date(now).toISOString(),
      })
    } catch (err) {
      console.warn('[slack.insights.forGroup] chat save failed:', err)
    }
  }
  return { text, messageCount: messages.length, mode: input.mode, rangeLabel: range.rangeLabel, cached }
}
