import type { SlackCreds } from './slack-token'

/**
 * Thin client over Slack's web API using the user's own web session
 * (xoxc token + d cookie) — acts as Alpir, so it can read his DMs and send as
 * him. Coexists with the existing xoxb bot sync. Write calls run only from a
 * confirmed staged action.
 */

const BASE = 'https://slack.com/api'

export class SlackApiError extends Error {
  constructor(public slackError: string) {
    super(`slack: ${slackError}`)
    this.name = 'SlackApiError'
  }
}

/** Max wait honoured from a 429 Retry-After before giving up on this call. */
const MAX_RETRY_AFTER_S = 30

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function callSlack<T = Record<string, unknown>>(
  creds: SlackCreds,
  method: string,
  params: Record<string, string> = {},
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const body = new URLSearchParams({ token: creds.token, ...params })
    const res = await fetch(`${BASE}/${method}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded; charset=utf-8',
        Cookie: creds.dsCookie ? `d=${creds.dCookie}; d-s=${creds.dsCookie}` : `d=${creds.dCookie}`,
      },
      body,
    })
    if (res.status === 429) {
      const wait = Number(res.headers.get('retry-after') ?? '1')
      if (attempt < 2 && wait <= MAX_RETRY_AFTER_S) {
        await sleep(Math.max(1, wait) * 1000)
        continue
      }
      throw new SlackApiError('ratelimited')
    }
    const json = (await res.json()) as { ok: boolean; error?: string } & T
    if (!json.ok) throw new SlackApiError(json.error ?? `http_${res.status}`)
    return json
  }
}

export async function authTest(creds: SlackCreds) {
  return callSlack<{ user: string; team: string; user_id: string; team_id: string; enterprise_id?: string }>(creds, 'auth.test')
}

export async function listConversations(
  creds: SlackCreds,
  opts: { types?: string; limit?: number } = {},
) {
  return callSlack<{ channels: Array<{ id: string; name?: string; is_im?: boolean; user?: string }> }>(
    creds,
    'conversations.list',
    { types: opts.types ?? 'public_channel,private_channel,im,mpim', limit: String(opts.limit ?? 200) },
  )
}

/**
 * The user's own conversations. Preferred over conversations.list on Enterprise
 * Grid, where workspace-wide listing is often org-restricted.
 */
export async function listUserConversations(
  creds: SlackCreds,
  opts: { types?: string; limit?: number } = {},
) {
  return callSlack<{ channels: Array<{ id: string; name?: string; is_im?: boolean; user?: string }> }>(
    creds,
    'users.conversations',
    { types: opts.types ?? 'public_channel,private_channel,im,mpim', limit: String(opts.limit ?? 200) },
  )
}

/** One message as conversations.history / .replies return it (fields we use). */
export interface SlackHistoryMessage {
  type?: string
  subtype?: string
  user?: string
  bot_id?: string
  text?: string
  ts: string
  thread_ts?: string
  reply_count?: number
  latest_reply?: string
  edited?: { ts: string }
  user_profile?: { real_name?: string; display_name?: string }
}

interface Paged {
  has_more?: boolean
  response_metadata?: { next_cursor?: string }
}

export async function conversationHistory(
  creds: SlackCreds,
  channel: string,
  opts: { limit?: number; oldest?: string; cursor?: string } = {},
) {
  return callSlack<{ messages: SlackHistoryMessage[] } & Paged>(creds, 'conversations.history', {
    channel,
    limit: String(opts.limit ?? 50),
    ...(opts.oldest ? { oldest: opts.oldest } : {}),
    ...(opts.cursor ? { cursor: opts.cursor } : {}),
  })
}

export async function conversationReplies(
  creds: SlackCreds,
  channel: string,
  ts: string,
  opts: { limit?: number; oldest?: string; cursor?: string } = {},
) {
  return callSlack<{ messages: SlackHistoryMessage[] } & Paged>(creds, 'conversations.replies', {
    channel,
    ts,
    limit: String(opts.limit ?? 100),
    ...(opts.oldest ? { oldest: opts.oldest } : {}),
    ...(opts.cursor ? { cursor: opts.cursor } : {}),
  })
}

export interface SlackConversationInfo {
  id: string
  name?: string
  is_im?: boolean
  is_mpim?: boolean
  is_private?: boolean
  is_general?: boolean
  is_archived?: boolean
  /** The other person, for a DM */
  user?: string
  /** Member ids — returned for group DMs (conversations.members itself is Grid-restricted) */
  members?: string[]
}

export async function conversationInfo(creds: SlackCreds, channel: string) {
  return callSlack<{ channel: SlackConversationInfo }>(creds, 'conversations.info', { channel })
}

interface CountsEntry {
  id: string
  latest?: string
  last_read?: string
  mention_count?: number
  has_unreads?: boolean
}

/**
 * The owner's own conversations with their latest ts — the web client's sidebar call.
 * On Enterprise Grid this is the one listing that works for a session token
 * (users.conversations / conversations.list are enterprise_is_restricted).
 */
export async function clientCounts(creds: SlackCreds) {
  return callSlack<{ channels?: CountsEntry[]; ims?: CountsEntry[]; mpims?: CountsEntry[] }>(creds, 'client.counts')
}

export interface SlackUserProfile {
  id: string
  name?: string
  real_name?: string
  deleted?: boolean
  is_bot?: boolean
  profile?: { email?: string; real_name?: string; display_name?: string; title?: string }
}

export async function usersInfo(creds: SlackCreds, user: string) {
  return callSlack<{ user: SlackUserProfile }>(creds, 'users.info', { user })
}

export async function searchMessages(creds: SlackCreds, query: string, opts: { count?: number } = {}) {
  return callSlack<{ messages: { matches: Array<{ text: string; ts: string; channel?: { id: string; name?: string } }> } }>(
    creds,
    'search.messages',
    { query, count: String(opts.count ?? 20) },
  )
}

export async function postMessage(
  creds: SlackCreds,
  p: { channel: string; text: string; threadTs?: string },
) {
  return callSlack<{ ts: string; channel: string }>(creds, 'chat.postMessage', {
    channel: p.channel,
    text: p.text,
    ...(p.threadTs ? { thread_ts: p.threadTs } : {}),
  })
}
