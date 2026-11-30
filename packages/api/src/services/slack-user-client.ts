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

async function callSlack<T = Record<string, unknown>>(
  creds: SlackCreds,
  method: string,
  params: Record<string, string> = {},
): Promise<T> {
  const body = new URLSearchParams({ token: creds.token, ...params })
  const res = await fetch(`${BASE}/${method}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded; charset=utf-8',
      Cookie: creds.dsCookie ? `d=${creds.dCookie}; d-s=${creds.dsCookie}` : `d=${creds.dCookie}`,
    },
    body,
  })
  const json = (await res.json()) as { ok: boolean; error?: string } & T
  if (!json.ok) throw new SlackApiError(json.error ?? `http_${res.status}`)
  return json
}

export async function authTest(creds: SlackCreds) {
  return callSlack<{ user: string; team: string; user_id: string; team_id: string }>(creds, 'auth.test')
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

export async function conversationHistory(
  creds: SlackCreds,
  channel: string,
  opts: { limit?: number } = {},
) {
  return callSlack<{ messages: Array<{ user?: string; text?: string; ts: string }> }>(
    creds,
    'conversations.history',
    { channel, limit: String(opts.limit ?? 50) },
  )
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
