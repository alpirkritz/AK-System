/**
 * Slack as a behavioral source (docs/specs/harness-behavioral-insights.md, phase 3).
 * One digest per enabled channel or DM per completed local day, inside the 30-day window.
 * A digest is tagged only when the owner took part and there is enough text to say something.
 * Shares the daily tagging cap with meeting analyses. A DM is attributed to its counterpart;
 * channels and group DMs carry no single person, so they never produce a person-level insight.
 */
import { and, asc, eq, gte, inArray, sql } from 'drizzle-orm'
import { slackChannels, slackDigestTags, slackMembers, slackMessages, type getDb } from '@ak-system/database'
import {
  BEHAVIORAL_DAILY_TAG_CAP,
  BEHAVIORAL_TAGS_VERSION,
  BEHAVIORAL_WINDOW_DAYS,
} from '@ak-system/types'
import { geminiTagger, taggedToday, type Tagger } from './behavioral-backfill'
import { behavioralColumns, normalizeBehavioralTags, type NormalizedBehavioralTags } from './behavioral-tags'
import { pickConversationWorkspaces } from './person-affiliation'
import { listAffiliations } from './person-workspaces'
import { findPersonBySlackUserId, getActiveConnection, parseIds } from './slack'

type Db = ReturnType<typeof getDb>

export const SLACK_DIGEST_MIN_MESSAGES = 6
export const SLACK_DIGEST_MIN_CHARS = 600
export const SLACK_DIGEST_MAX_CHARS = 12000

export interface SlackDigestRunResult {
  tagged: number
  skipped: number
  capLeft: number
}

function localDay(ts: number): string {
  const d = new Date(ts)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function hhmm(ts: number): string {
  const d = new Date(ts)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

export async function tagSlackDigests(
  db: Db,
  opts: { limit?: number; now?: Date; tagger?: Tagger } = {},
): Promise<SlackDigestRunResult> {
  const now = opts.now ?? new Date()
  const tagger = opts.tagger ?? geminiTagger
  const used = await taggedToday(db, now) // analyses + digests share one cap
  const capLeft = Math.max(0, BEHAVIORAL_DAILY_TAG_CAP - used)
  const take = Math.min(opts.limit ?? 20, capLeft)
  if (take <= 0) return { tagged: 0, skipped: 0, capLeft }

  const conn = await getActiveConnection(db)
  const channels = await db
    .select()
    .from(slackChannels)
    .where(conn ? and(eq(slackChannels.teamId, conn.teamId), sql`${slackChannels.enabled} = 1`) : sql`${slackChannels.enabled} = 1`)
  if (channels.length === 0) return { tagged: 0, skipped: 0, capLeft }
  const channelById = new Map(channels.map((c) => [c.channelId, c]))

  const selfIds = new Set(
    (await db.select({ userId: slackMembers.userId }).from(slackMembers).where(sql`${slackMembers.isSelf} = 1`)).map((r) => r.userId),
  )
  if (conn?.botUserId) selfIds.add(conn.botUserId)

  const since = now.getTime() - BEHAVIORAL_WINDOW_DAYS * 86400000
  const today = localDay(now.getTime())
  const rows = await db
    .select({ channelId: slackMessages.channelId, userId: slackMessages.userId, userName: slackMessages.userName, text: slackMessages.text, ts: slackMessages.ts })
    .from(slackMessages)
    .where(and(inArray(slackMessages.channelId, [...channelById.keys()]), gte(slackMessages.ts, since), sql`${slackMessages.deleted} = 0`))
    .orderBy(asc(slackMessages.ts))

  const groups = new Map<string, typeof rows>()
  for (const r of rows) {
    const day = localDay(r.ts)
    if (day >= today) continue // the day is still going
    const key = `${r.channelId}|${day}`
    groups.set(key, [...(groups.get(key) ?? []), r])
  }

  const done = new Set(
    (await db.select({ c: slackDigestTags.channelId, d: slackDigestTags.day }).from(slackDigestTags).where(gte(slackDigestTags.tagsVersion, BEHAVIORAL_TAGS_VERSION))).map((r) => `${r.c}|${r.d}`),
  )

  let tagged = 0
  let skipped = 0
  for (const [key, msgs] of [...groups.entries()].sort()) {
    if (tagged >= take) break
    if (done.has(key)) continue
    const [channelId, day] = key.split('|') as [string, string]
    const text = msgs
      .map((m) => `[${hhmm(m.ts)}] ${selfIds.has(m.userId) ? 'אני' : m.userName}: ${m.text}`)
      .join('\n')
      .slice(0, SLACK_DIGEST_MAX_CHARS)
    const ownerSpoke = msgs.some((m) => selfIds.has(m.userId))
    if (!ownerSpoke || msgs.length < SLACK_DIGEST_MIN_MESSAGES || text.length < SLACK_DIGEST_MIN_CHARS) {
      skipped++
      continue
    }

    const channel = channelById.get(channelId)!
    let personId: string | null = null
    if (channel.kind === 'dm') {
      const counterpart = parseIds(channel.memberIds).find((id) => !selfIds.has(id))
      if (counterpart) personId = await findPersonBySlackUserId(db, channel.teamId, counterpart)
    }

    let normalized: NormalizedBehavioralTags
    try {
      const candidates = personId ? [{ id: personId, name: channel.name }] : []
      normalized = normalizeBehavioralTags(
        await tagger({ transcript: text, meetingTitle: channel.name, candidates }),
        text,
        candidates.map((c) => c.id),
      )
    } catch {
      continue // retried next run; the cap counts only successes
    }

    const affiliations = personId ? await listAffiliations(db, [personId]).catch(() => new Map()) : new Map()
    const values = {
      channelId,
      day,
      personId,
      messageCount: msgs.length,
      ...behavioralColumns(normalized, pickConversationWorkspaces(null, affiliations)),
    }
    await db
      .insert(slackDigestTags)
      .values({ id: `sdt_${channelId}_${day}`, createdAt: now.toISOString(), ...values })
      .onConflictDoUpdate({ target: [slackDigestTags.channelId, slackDigestTags.day], set: values })
    tagged++
  }
  return { tagged, skipped, capLeft: Math.max(0, capLeft - tagged) }
}
