import { getDb, whatsappGroups, eq } from '@ak-system/database'
import {
  buildCommitmentNotification,
  createDebouncedRunner,
  createSerialLock,
  freshCommitments,
  messagesLookLikeCommitments,
  scanDmCommitments,
  scanGroupCommitments,
  type DebouncedRunner,
  type ProposedCommitmentLabel,
} from '@ak-system/api'
import { createNotification } from '@/lib/notification-store'
import { hasPositiveCount, reindexHarnessScopes } from '@/lib/harness-incremental'

/**
 * Live commitment scan: when the bridge delivers a fresh WhatsApp message, scan that chat after a
 * short quiet period instead of waiting for the 10-minute cron. Docs: docs/specs/whatsapp-realtime-ingest.md.
 *
 * The cron stays as the safety net. Both paths go through the same locks, so they never classify
 * the same chat at once, and `proposeCommitments` skips a source message that already has a row,
 * so a message seen by both produces one commitment.
 */

interface LiveScanState {
  dmLock: ReturnType<typeof createSerialLock>
  groupLock: ReturnType<typeof createSerialLock>
  dm: DebouncedRunner
  group: DebouncedRunner
}

// Route handlers can be bundled separately; a global keeps one lock and one debounce for the process.
const KEY = Symbol.for('ak.whatsapp.liveScan')
type GlobalWithState = typeof globalThis & { [KEY]?: LiveScanState }

function delayMs(): number {
  const raw = Number(process.env.WHATSAPP_LIVE_SCAN_DELAY_MS)
  return Number.isFinite(raw) && raw >= 0 ? raw : 20_000
}

export function liveScanEnabled(): boolean {
  return process.env.WHATSAPP_LIVE_SCAN !== 'off'
}

async function notifyProposed(proposed: ProposedCommitmentLabel[]): Promise<void> {
  const fresh = freshCommitments(proposed)
  if (fresh.length === 0) return
  const { title, body } = buildCommitmentNotification(fresh)
  await createNotification({ title, body, url: '/commitments', type: 'system' })
}

function state(): LiveScanState {
  const g = globalThis as GlobalWithState
  if (g[KEY]) return g[KEY]
  const dmLock = createSerialLock()
  const groupLock = createSerialLock()
  const onError = (key: string, err: unknown) => console.error('[whatsapp-live-scan]', key, err)
  const created: LiveScanState = {
    dmLock,
    groupLock,
    dm: createDebouncedRunner({
      delayMs: delayMs(),
      onError,
      run: async (personId) => {
        const result = await dmLock(() => scanDmCommitments(getDb(), Date.now(), { personIds: [personId] }))
        await notifyProposed(result.proposed)
      },
    }),
    group: createDebouncedRunner({
      delayMs: delayMs(),
      onError,
      // The group scan is cursor based (only messages newer than the last scan), so one full run
      // after a quiet period is cheap and cannot move the cursor past an unscanned group.
      run: async () => {
        const result = await groupLock(() => scanGroupCommitments(getDb()))
        await notifyProposed(result.proposed)
        await reindexHarnessScopes(['commitments'], hasPositiveCount(result))
      },
    }),
  }
  g[KEY] = created
  return created
}

/** Cron and live trigger share these so one chat is never classified twice at the same moment. */
export function withDmScanLock<T>(task: () => Promise<T>): Promise<T> {
  return state().dmLock(task)
}
export function withGroupScanLock<T>(task: () => Promise<T>): Promise<T> {
  return state().groupLock(task)
}

/** Fresh 1:1 messages were stored for these people. Fire and forget. */
export function scheduleDmLiveScan(personIds: string[]): void {
  if (!liveScanEnabled() || personIds.length === 0) return
  const s = state()
  for (const id of personIds) s.dm.schedule(id)
}

/**
 * Fresh messages were stored for an enabled group. Groups are chattier than allowlisted 1:1 chats,
 * so the scan only wakes when a message reads like a promise or request, or hits a group keyword.
 */
export async function scheduleGroupLiveScan(
  groupJid: string,
  messages: { id: string; text: string; ts: number }[],
): Promise<void> {
  if (!liveScanEnabled() || messages.length === 0) return
  let keywords: string[] = []
  try {
    const [row] = await getDb().select({ keywords: whatsappGroups.keywords }).from(whatsappGroups).where(eq(whatsappGroups.jid, groupJid)).limit(1)
    const parsed = row?.keywords ? (JSON.parse(row.keywords) as unknown) : []
    if (Array.isArray(parsed)) keywords = parsed.filter((k): k is string => typeof k === 'string')
  } catch {
    // No keywords is fine: the heuristic gate still applies.
  }
  if (!messagesLookLikeCommitments(messages, keywords)) return
  state().group.schedule('groups')
}
