import type { StorageState } from './connector-store'

/**
 * Slack web-session credentials ridden from the captured storage_state: the
 * `xoxc-` web token (in localStorage, e.g. localConfig_v2) plus the `d` cookie,
 * which must be sent together. Secrets stay in memory — never logged.
 */
export interface SlackCreds {
  token: string
  dCookie: string
  /** Enterprise Grid session cookie — required alongside `d` on Grid orgs. */
  dsCookie?: string
  teamId?: string
}

export function extractSlackCreds(state: StorageState): SlackCreds | null {
  let token: string | null = null
  let teamId: string | undefined
  for (const origin of state.origins ?? []) {
    for (const item of origin.localStorage ?? []) {
      if (typeof item.value !== 'string') continue
      if (!token) {
        const m = item.value.match(/xoxc-[0-9A-Za-z-]+/)
        if (m) token = m[0]
      }
      if (!teamId) {
        const t = item.value.match(/"(T[0-9A-Z]{6,})"/)
        if (t) teamId = t[1]
      }
    }
  }
  const findCookie = (name: string) =>
    (state.cookies ?? []).find((c) => /(^|\.)slack\.com$/.test(c.domain) && c.name === name)
  const d = findCookie('d')
  const ds = findCookie('d-s')
  if (!token || !d) return null
  return { token, dCookie: d.value, dsCookie: ds?.value, teamId }
}
