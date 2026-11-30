import { describe, it, expect, vi, afterEach } from 'vitest'
import { authTest, postMessage, searchMessages, SlackApiError } from './slack-user-client'
import { extractSlackCreds } from './slack-token'
import type { StorageState } from './connector-store'

const creds = { token: 'xoxc-abc', dCookie: 'xoxd-zzz', dsCookie: 'xoxd-s-www' }
let last: { url: string; init: RequestInit }
function mock(body: unknown) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      last = { url: String(url), init }
      return { ok: true, status: 200, json: async () => body }
    }),
  )
}
afterEach(() => vi.unstubAllGlobals())

describe('slack-user-client', () => {
  it('sends token + d cookie and parses auth.test', async () => {
    mock({ ok: true, user: 'alpir', team: 'Yum', user_id: 'U1', team_id: 'T1' })
    const r = await authTest(creds)
    expect(r.user_id).toBe('U1')
    expect(last.url).toContain('/api/auth.test')
    expect((last.init.headers as Record<string, string>).Cookie).toBe('d=xoxd-zzz; d-s=xoxd-s-www')
    expect(String(last.init.body)).toContain('token=xoxc-abc')
  })

  it('throws SlackApiError on ok:false', async () => {
    mock({ ok: false, error: 'not_authed' })
    await expect(authTest(creds)).rejects.toBeInstanceOf(SlackApiError)
  })

  it('postMessage includes channel, text and thread_ts', async () => {
    mock({ ok: true, ts: '1.2', channel: 'C1' })
    await postMessage(creds, { channel: 'C1', text: 'hi', threadTs: '9.9' })
    expect(last.url).toContain('/api/chat.postMessage')
    const body = String(last.init.body)
    expect(body).toContain('channel=C1')
    expect(body).toContain('thread_ts=9.9')
  })

  it('searchMessages passes the query', async () => {
    mock({ ok: true, messages: { matches: [] } })
    await searchMessages(creds, 'budget review')
    expect(String(last.init.body)).toContain('query=budget+review')
  })
})

describe('extractSlackCreds', () => {
  it('pulls the xoxc token and d cookie from state', () => {
    const state: StorageState = {
      cookies: [
        { name: 'd', value: 'xoxd-ck', domain: '.slack.com' },
        { name: 'd-s', value: 'xoxd-s-ck', domain: '.slack.com' },
      ],
      origins: [
        {
          origin: 'https://app.slack.com',
          localStorage: [{ name: 'localConfig_v2', value: JSON.stringify({ teams: { T0AB123: { token: 'xoxc-tok-123' } } }) }],
        },
      ],
    }
    expect(extractSlackCreds(state)).toEqual({ token: 'xoxc-tok-123', dCookie: 'xoxd-ck', dsCookie: 'xoxd-s-ck', teamId: 'T0AB123' })
  })

  it('returns null without both token and cookie', () => {
    expect(extractSlackCreds({ cookies: [], origins: [] })).toBeNull()
  })
})
