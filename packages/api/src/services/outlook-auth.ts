import { getState, saveState, markRefresh, type StorageState } from './connector-store'
import {
  extractOutlookBearer,
  extractRefreshContext,
  patchOutlookBearer,
  secondsUntilExpiry,
  type OutlookBearer,
} from './outlook-token'

/**
 * Outlook token manager. Preference order: a cached bearer that is still fresh →
 * a silent HTTP refresh via the MSAL refresh token (no browser) → a stale-but-
 * still-usable bearer (degraded). When nothing works we flag needs_login; the
 * 6-hourly headless browser refresh (cron) then re-captures a session.
 */

const REFRESH_AHEAD_SECONDS = 6 * 3600 // refresh proactively when <6h left
const MIN_USABLE_SECONDS = 120 // a bearer with less than this is treated as expired
const TOKEN_SCOPE = 'https://outlook.office.com/.default'

export class ConnectorAuthError extends Error {
  constructor(
    message: string,
    public needsLogin = false,
  ) {
    super(message)
    this.name = 'ConnectorAuthError'
  }
}

/** A valid Outlook bearer, refreshing silently if needed. Throws if re-login is required. */
export async function getValidOutlookBearer(): Promise<string> {
  const state = await getState('outlook')
  if (!state) throw new ConnectorAuthError('Outlook is not connected', true)

  const bearer = extractOutlookBearer(state)
  if (bearer && secondsUntilExpiry(bearer) > REFRESH_AHEAD_SECONDS) return bearer.token

  const refreshed = await tryRefresh(state).catch(() => null)
  if (refreshed) return refreshed.token

  if (bearer && secondsUntilExpiry(bearer) > MIN_USABLE_SECONDS) return bearer.token

  throw new ConnectorAuthError('Outlook token expired and silent refresh failed', true)
}

/** Force a silent refresh (used by the 401 retry path and the refresh cron). */
export async function refreshOutlookNow(): Promise<OutlookBearer | null> {
  const state = await getState('outlook')
  if (!state) return null
  return tryRefresh(state)
}

async function tryRefresh(state: StorageState): Promise<OutlookBearer | null> {
  const ctx = extractRefreshContext(state)
  if (!ctx) {
    await markRefresh('outlook', false, { error: 'no refresh token in stored state' })
    return null
  }
  const body = new URLSearchParams({
    client_id: ctx.clientId,
    grant_type: 'refresh_token',
    refresh_token: ctx.refreshToken,
    scope: TOKEN_SCOPE,
  })
  const res = await fetch(`https://login.microsoftonline.com/${ctx.tenantId}/oauth2/v2.0/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  })
  if (!res.ok) {
    await markRefresh('outlook', false, { error: `token endpoint returned ${res.status}` })
    return null
  }
  const json = (await res.json()) as {
    access_token: string
    expires_in?: number
    refresh_token?: string
  }
  if (!json.access_token) {
    await markRefresh('outlook', false, { error: 'token endpoint returned no access_token' })
    return null
  }
  const expiresOn = Math.floor(Date.now() / 1000) + (json.expires_in ?? 3600)
  const nextState = patchOutlookBearer(state, {
    token: json.access_token,
    expiresOn,
    refreshToken: json.refresh_token,
  })
  // saveState re-encrypts and marks the connection connected + refreshed.
  await saveState('outlook', nextState, { tokenExpiresAt: new Date(expiresOn * 1000).toISOString() })
  return { token: json.access_token, expiresAt: expiresOn }
}
