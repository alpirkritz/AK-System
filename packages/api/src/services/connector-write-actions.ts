import { randomUUID } from 'crypto'
import { and, eq } from 'drizzle-orm'
import { getDb, connectorWriteActions, type ConnectorWriteAction } from '@ak-system/database'
import type { Provider } from './connector-store'

/**
 * Two-step write staging. `stageAction` (prepare) records a pending action with a
 * human summary and a 30-minute TTL; `claimForConfirm` (confirm) consumes it
 * exactly once, only while still pending and unexpired. The "confirm must follow a
 * new user message" rule is enforced one layer up (prepare and confirm are
 * separate tRPC calls / turns); this service guarantees single-use + expiry.
 */

export type WriteKind =
  | 'sendMail'
  | 'replyMail'
  | 'forwardMail'
  | 'createEvent'
  | 'updateEvent'
  | 'cancelEvent'
  | 'respondInvite'
  | 'slackSend'
  | 'slackReply'

export const ACTION_TTL_MS = 30 * 60 * 1000

export type WriteActionErrorCode = 'not_found' | 'already_handled' | 'expired'

export class WriteActionError extends Error {
  constructor(
    public code: WriteActionErrorCode,
    message: string,
  ) {
    super(message)
    this.name = 'WriteActionError'
  }
}

export interface PendingSummary {
  id: string
  provider: Provider
  kind: WriteKind
  summary: string
  createdAt: string
  expiresAt: string
}

export async function stageAction(
  input: { provider: Provider; kind: WriteKind; summary: string; payload: unknown },
  now = Date.now(),
): Promise<{ id: string; summary: string; expiresAt: string }> {
  const id = randomUUID()
  const createdAt = new Date(now).toISOString()
  const expiresAt = new Date(now + ACTION_TTL_MS).toISOString()
  await getDb()
    .insert(connectorWriteActions)
    .values({
      id,
      provider: input.provider,
      kind: input.kind,
      payloadJson: JSON.stringify(input.payload ?? {}),
      summary: input.summary,
      status: 'pending',
      createdAt,
      expiresAt,
      confirmedAt: null,
    })
  return { id, summary: input.summary, expiresAt }
}

export async function getAction(id: string): Promise<ConnectorWriteAction | null> {
  const rows = await getDb()
    .select()
    .from(connectorWriteActions)
    .where(eq(connectorWriteActions.id, id))
    .limit(1)
  return rows[0] ?? null
}

export async function listPending(now = Date.now()): Promise<PendingSummary[]> {
  const rows = await getDb()
    .select()
    .from(connectorWriteActions)
    .where(eq(connectorWriteActions.status, 'pending'))
  return rows
    .filter((r) => Date.parse(r.expiresAt) > now)
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
    .map((r) => ({
      id: r.id,
      provider: r.provider as Provider,
      kind: r.kind as WriteKind,
      summary: r.summary,
      createdAt: r.createdAt,
      expiresAt: r.expiresAt,
    }))
}

/** Consume a pending action for execution. Throws if missing / expired / already handled. */
export async function claimForConfirm(
  id: string,
  now = Date.now(),
): Promise<{ provider: Provider; kind: WriteKind; payload: unknown }> {
  const row = await getAction(id)
  if (!row) throw new WriteActionError('not_found', 'write action not found')
  if (row.status !== 'pending') throw new WriteActionError('already_handled', `write action is ${row.status}`)
  if (Date.parse(row.expiresAt) <= now) {
    await setStatus(id, 'expired')
    throw new WriteActionError('expired', 'write action expired')
  }
  await getDb()
    .update(connectorWriteActions)
    .set({ status: 'confirmed', confirmedAt: new Date(now).toISOString() })
    .where(and(eq(connectorWriteActions.id, id), eq(connectorWriteActions.status, 'pending')))
  const after = await getAction(id)
  if (!after || after.status !== 'confirmed') {
    throw new WriteActionError('already_handled', 'write action was already handled')
  }
  return { provider: row.provider as Provider, kind: row.kind as WriteKind, payload: JSON.parse(row.payloadJson) }
}

async function setStatus(id: string, status: 'done' | 'failed' | 'expired'): Promise<void> {
  await getDb().update(connectorWriteActions).set({ status }).where(eq(connectorWriteActions.id, id))
}

/** Record the execution outcome of a confirmed action. */
export async function markDone(id: string, ok: boolean): Promise<void> {
  await setStatus(id, ok ? 'done' : 'failed')
}

/** Drop a pending action without executing it (user discarded it). */
export async function discard(id: string): Promise<void> {
  await setStatus(id, 'expired')
}
