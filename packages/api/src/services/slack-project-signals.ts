/**
 * What was said in the Slack channels linked to a project, for meeting prep.
 * A channel is linked by slack_channels.project_id (docs/specs/slack-channel-project-link.md).
 * The link is explicit, so these messages are never filtered out by the meeting's world.
 * Raw messages only: prep runs 15 minutes before the meeting and adds no model call of its own.
 */
import { and, desc, eq, gte, inArray, sql } from 'drizzle-orm'
import { slackChannels, slackMessages, type getDb } from '@ak-system/database'

type Db = ReturnType<typeof getDb>

/** Used when the project has no earlier meeting to measure from. */
export const DEFAULT_WINDOW_DAYS = 14
/** Never reach further back than this, however long ago the last meeting was. */
export const MAX_WINDOW_DAYS = 30
export const MAX_MESSAGES_PER_CHANNEL = 15
export const MAX_MESSAGES_TOTAL = 40
export const MAX_TEXT_CHARS = 280

export interface ProjectSlackMessage {
  userName: string
  text: string
  ts: number
  permalink: string
}

export interface ProjectSlackChannel {
  channelId: string
  channelName: string
  messages: ProjectSlackMessage[]
}

export interface ProjectSlackSignals {
  /** YYYY-MM-DD the window starts at. */
  since: string
  /** True when `since` is the project's previous meeting, false for the default window. */
  sinceLastMeeting: boolean
  channels: ProjectSlackChannel[]
}

const DAY_MS = 86_400_000

function isoDay(ms: number): string {
  const d = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** https://slack.com/archives/C123/p1234567890123456 from the channel id and Slack's "1234567890.123456". */
export function slackPermalink(channelId: string, slackTs: string): string {
  return `https://slack.com/archives/${channelId}/p${slackTs.replace('.', '')}`
}

function clip(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > MAX_TEXT_CHARS ? `${flat.slice(0, MAX_TEXT_CHARS - 1)}…` : flat
}

/**
 * Messages from the project's enabled, linked channels since its previous meeting (or the last
 * 14 days), newest first within each channel. Null when the project has no linked channel or
 * nothing was said in them.
 */
export async function projectSlackSignals(
  db: Db,
  input: { projectId: string; meetingDate: string; previousMeetingDate?: string | null; now?: number },
): Promise<ProjectSlackSignals | null> {
  const now = input.now ?? Date.now()
  const channels = (await db
    .select({ channelId: slackChannels.channelId, name: slackChannels.name })
    .from(slackChannels)
    .where(and(eq(slackChannels.projectId, input.projectId), eq(slackChannels.kind, 'channel'), sql`${slackChannels.enabled} = 1`))) as {
    channelId: string
    name: string
  }[]
  if (channels.length === 0) return null

  const floor = now - MAX_WINDOW_DAYS * DAY_MS
  const previous = input.previousMeetingDate && input.previousMeetingDate < input.meetingDate ? input.previousMeetingDate : null
  const previousMs = previous ? new Date(`${previous}T00:00:00`).getTime() : NaN
  const sinceLastMeeting = Number.isFinite(previousMs)
  const sinceMs = Math.max(sinceLastMeeting ? previousMs : now - DEFAULT_WINDOW_DAYS * DAY_MS, floor)

  const rows = (await db
    .select({
      channelId: slackMessages.channelId,
      slackTs: slackMessages.slackTs,
      userName: slackMessages.userName,
      text: slackMessages.text,
      ts: slackMessages.ts,
    })
    .from(slackMessages)
    .where(
      and(
        inArray(
          slackMessages.channelId,
          channels.map((c) => c.channelId),
        ),
        gte(slackMessages.ts, sinceMs),
        sql`${slackMessages.deleted} = 0`,
      ),
    )
    .orderBy(desc(slackMessages.ts))) as { channelId: string; slackTs: string; userName: string; text: string; ts: number }[]

  const byChannel = new Map<string, ProjectSlackMessage[]>()
  let total = 0
  for (const row of rows) {
    if (total >= MAX_MESSAGES_TOTAL) break
    if (!row.text.trim()) continue
    const list = byChannel.get(row.channelId) ?? []
    if (list.length >= MAX_MESSAGES_PER_CHANNEL) continue
    list.push({ userName: row.userName, text: clip(row.text), ts: row.ts, permalink: slackPermalink(row.channelId, row.slackTs) })
    byChannel.set(row.channelId, list)
    total += 1
  }

  const result: ProjectSlackChannel[] = channels
    .map((c) => ({ channelId: c.channelId, channelName: c.name, messages: byChannel.get(c.channelId) ?? [] }))
    .filter((c) => c.messages.length > 0)
  if (result.length === 0) return null
  return { since: isoDay(sinceMs), sinceLastMeeting, channels: result }
}

/** The signals as a prompt block, empty when there are none. */
export function formatProjectSlackSignals(signals: ProjectSlackSignals | null | undefined, projectName: string | null): string {
  if (!signals || signals.channels.length === 0) return ''
  const lines: string[] = [
    `What was written in the Slack channels of the project${projectName ? ` ${projectName}` : ''} since ${
      signals.sinceLastMeeting ? 'the previous meeting of this project' : 'the last two weeks'
    } (${signals.since}). Raw messages, not yet summarized; newest first. Cite the channel when you use one:`,
  ]
  for (const channel of signals.channels) {
    lines.push(`#${channel.channelName}`)
    for (const m of channel.messages) {
      lines.push(`- ${isoDay(m.ts)} ${m.userName}: ${m.text} (${m.permalink})`)
    }
  }
  return lines.join('\n')
}
