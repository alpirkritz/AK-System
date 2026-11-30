import { randomUUID } from 'crypto'
import { eq } from 'drizzle-orm'
import { getDb, ssoConnections, type SsoConnection, type NewSsoConnection } from '@ak-system/database'
import { encryptState, decryptState } from '../lib/connectors-crypto'

/** Work connectors we ride via the user's own SSO session. */
export type Provider = 'outlook' | 'slack'
export type ConnectorStatus = 'pending' | 'connected' | 'needs_login' | 'error'

/** Playwright storage_state shape (the parts we rely on). */
export interface StorageState {
  cookies: Array<{
    name: string; value: string; domain: string; path?: string
    expires?: number; httpOnly?: boolean; secure?: boolean; sameSite?: string
  }>
  origins: Array<{ origin: string; localStorage: Array<{ name: string; value: string }> }>
}

export interface ConnectionMeta {
  label?: string
  realmId?: string | null
  scopes?: string | null
  tokenExpiresAt?: string | null
}

const nowIso = () => new Date().toISOString()

export async function getConnection(provider: Provider): Promise<SsoConnection | null> {
  const rows = await getDb()
    .select()
    .from(ssoConnections)
    .where(eq(ssoConnections.provider, provider))
    .limit(1)
  return rows[0] ?? null
}

/** Decrypt and return the stored storage_state, or null if not connected. */
export async function getState(provider: Provider): Promise<StorageState | null> {
  const conn = await getConnection(provider)
  if (!conn) return null
  return decryptState<StorageState>(conn.stateEncrypted, conn.stateIv)
}

/** Insert or replace the encrypted state for a provider (marks it connected). */
export async function saveState(
  provider: Provider,
  state: StorageState,
  meta: ConnectionMeta = {},
): Promise<void> {
  const { encrypted, iv } = encryptState(state)
  const existing = await getConnection(provider)
  const now = nowIso()
  if (existing) {
    await getDb()
      .update(ssoConnections)
      .set({
        stateEncrypted: encrypted,
        stateIv: iv,
        realmId: meta.realmId ?? existing.realmId,
        scopes: meta.scopes ?? existing.scopes,
        tokenExpiresAt: meta.tokenExpiresAt ?? existing.tokenExpiresAt,
        status: 'connected',
        lastRefreshAt: now,
        lastRefreshOk: 1,
        lastError: null,
        updatedAt: now,
      })
      .where(eq(ssoConnections.id, existing.id))
    return
  }
  const row: NewSsoConnection = {
    id: randomUUID(),
    provider,
    label: meta.label ?? provider,
    stateEncrypted: encrypted,
    stateIv: iv,
    tokenExpiresAt: meta.tokenExpiresAt ?? null,
    realmId: meta.realmId ?? null,
    scopes: meta.scopes ?? null,
    status: 'connected',
    lastRefreshAt: now,
    lastRefreshOk: 1,
    lastError: null,
    createdAt: now,
    updatedAt: now,
  }
  await getDb().insert(ssoConnections).values(row)
}

/** Record the outcome of a refresh attempt; a failure flips status to needs_login. */
export async function markRefresh(
  provider: Provider,
  ok: boolean,
  opts: { error?: string | null; tokenExpiresAt?: string | null } = {},
): Promise<void> {
  const existing = await getConnection(provider)
  if (!existing) return
  const now = nowIso()
  await getDb()
    .update(ssoConnections)
    .set({
      lastRefreshAt: now,
      lastRefreshOk: ok ? 1 : 0,
      lastError: ok ? null : opts.error ?? 'refresh failed',
      status: ok ? 'connected' : 'needs_login',
      tokenExpiresAt: opts.tokenExpiresAt ?? existing.tokenExpiresAt,
      updatedAt: now,
    })
    .where(eq(ssoConnections.id, existing.id))
}

export async function setStatus(
  provider: Provider,
  status: ConnectorStatus,
  error?: string | null,
): Promise<void> {
  const existing = await getConnection(provider)
  if (!existing) return
  await getDb()
    .update(ssoConnections)
    .set({ status, lastError: error ?? null, updatedAt: nowIso() })
    .where(eq(ssoConnections.id, existing.id))
}
