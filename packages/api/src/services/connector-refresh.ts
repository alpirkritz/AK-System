import { getConnection, setStatus, type Provider } from './connector-store'
import { getValidOutlookBearer, refreshOutlookNow } from './outlook-auth'
import { withSlack } from './slack-api'
import { authTest } from './slack-user-client'

/**
 * Continuity / keep-alive. Run on a schedule (every 6h on EC2) to keep each
 * captured SSO session alive WITHOUT any official API integration:
 *  - Outlook: silent HTTP refresh of the bearer via the MSAL refresh token
 *    (rolls the refresh token, so the session stays alive indefinitely). Falls
 *    back to a still-valid cached bearer.
 *  - Slack: an auth.test heartbeat; the session cookies (d + d-s) are long-lived.
 * If a provider can no longer be revived, it is flagged needs_login so the app
 * can alert Alpir to re-capture — the session is never silently dead.
 */

export interface RefreshResult {
  provider: Provider
  ok: boolean
  status: 'connected' | 'needs_login' | 'missing'
  error?: string
}

export async function refreshOutlookConnector(): Promise<RefreshResult> {
  const conn = await getConnection('outlook')
  if (!conn) return { provider: 'outlook', ok: false, status: 'missing' }
  try {
    const refreshed = await refreshOutlookNow()
    if (refreshed) return { provider: 'outlook', ok: true, status: 'connected' }
    // Refresh did not rotate a token — is the cached bearer still usable?
    await getValidOutlookBearer()
    return { provider: 'outlook', ok: true, status: 'connected' }
  } catch (err) {
    const message = (err as Error).message
    await setStatus('outlook', 'needs_login', message)
    return { provider: 'outlook', ok: false, status: 'needs_login', error: message }
  }
}

export async function refreshSlackConnector(): Promise<RefreshResult> {
  const conn = await getConnection('slack')
  if (!conn) return { provider: 'slack', ok: false, status: 'missing' }
  try {
    await withSlack((c) => authTest(c)) // flips to needs_login on auth failure
    await setStatus('slack', 'connected')
    return { provider: 'slack', ok: true, status: 'connected' }
  } catch (err) {
    const message = (err as Error).message
    return { provider: 'slack', ok: false, status: 'needs_login', error: message }
  }
}

export async function refreshAllConnectors(): Promise<RefreshResult[]> {
  const results: RefreshResult[] = []
  results.push(await refreshOutlookConnector())
  results.push(await refreshSlackConnector())
  return results
}

/** Providers that need Alpir to re-capture a session (for the alert + morning brief). */
export function connectorsNeedingLogin(results: RefreshResult[]): Provider[] {
  return results.filter((r) => r.status === 'needs_login').map((r) => r.provider)
}
