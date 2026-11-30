import type { StorageState } from './connector-store'

/**
 * The Outlook Web client (MSAL) caches tokens in localStorage. We read the
 * access token whose audience is outlook.office.com and that carries mailbox
 * scopes, plus the refresh token for silent HTTP renewal. Secrets stay in
 * memory — never logged.
 */

export interface OutlookBearer {
  token: string
  /** epoch seconds */
  expiresAt: number
}

export interface OutlookRefreshContext {
  refreshToken: string
  tenantId: string
  clientId: string
}

function* msalCredentials(state: StorageState): Generator<Record<string, unknown>> {
  for (const origin of state.origins ?? []) {
    for (const item of origin.localStorage ?? []) {
      let parsed: unknown
      try {
        parsed = JSON.parse(item.value)
      } catch {
        continue
      }
      if (parsed && typeof parsed === 'object' && 'credentialType' in parsed) {
        yield parsed as Record<string, unknown>
      }
    }
  }
}

/** The access token for the Outlook REST v2.0 data plane (mail + calendar). */
export function extractOutlookBearer(state: StorageState): OutlookBearer | null {
  for (const cred of msalCredentials(state)) {
    const target = cred.target
    if (
      cred.credentialType === 'AccessToken' &&
      typeof target === 'string' &&
      target.includes('https://outlook.office.com/') &&
      target.includes('Mail.ReadWrite') &&
      typeof cred.secret === 'string'
    ) {
      return { token: cred.secret, expiresAt: Number(cred.expiresOn) || 0 }
    }
  }
  return null
}

/** Refresh-token + tenant/client needed for a silent OAuth token refresh (no browser). */
export function extractRefreshContext(state: StorageState): OutlookRefreshContext | null {
  let refreshToken: string | null = null
  let tenantId: string | null = null
  let clientId: string | null = null
  for (const cred of msalCredentials(state)) {
    if (cred.credentialType === 'RefreshToken' && typeof cred.secret === 'string') {
      refreshToken = cred.secret
      if (typeof cred.clientId === 'string') clientId = cred.clientId
    }
    if (cred.credentialType === 'AccessToken') {
      if (typeof cred.realm === 'string') tenantId = cred.realm
      if (!clientId && typeof cred.clientId === 'string') clientId = cred.clientId
    }
  }
  if (!refreshToken || !clientId) return null
  return { refreshToken, tenantId: tenantId ?? 'common', clientId }
}

/** Seconds until the bearer expires (negative if already expired). */
export function secondsUntilExpiry(bearer: OutlookBearer, now = Date.now()): number {
  return bearer.expiresAt - Math.floor(now / 1000)
}

/**
 * Return a copy of the state with the Outlook access token (and optionally the
 * refresh token) replaced after a silent refresh, so the next read uses the
 * fresh token. Non-mutating.
 */
export function patchOutlookBearer(
  state: StorageState,
  next: { token: string; expiresOn: number; refreshToken?: string },
): StorageState {
  const clone: StorageState = JSON.parse(JSON.stringify(state))
  for (const origin of clone.origins ?? []) {
    for (const item of origin.localStorage ?? []) {
      let v: Record<string, unknown>
      try {
        v = JSON.parse(item.value)
      } catch {
        continue
      }
      const target = v.target
      if (
        v.credentialType === 'AccessToken' &&
        typeof target === 'string' &&
        target.includes('https://outlook.office.com/') &&
        target.includes('Mail.ReadWrite')
      ) {
        v.secret = next.token
        v.expiresOn = String(next.expiresOn)
        item.value = JSON.stringify(v)
      } else if (next.refreshToken && v.credentialType === 'RefreshToken') {
        v.secret = next.refreshToken
        item.value = JSON.stringify(v)
      }
    }
  }
  return clone
}
