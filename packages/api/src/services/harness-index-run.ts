/**
 * Index the world model under the `index` lock and leave a run record (spec: harness-hardening, section B).
 *
 * Every sync cron asks for a re-index of its own scopes, so two can overlap. The second one
 * does not race the first and is not lost either: it leaves its scopes as pending, and the
 * run holding the lock indexes them before it lets go.
 */
import { type getDb } from '@ak-system/database'
import { HARNESS_SCOPES, indexHarnessWorld, type HarnessScope, type IndexResult } from './harness-context'
import { addPendingIndexScopes, beginRun, drainPendingIndexScopes, finishRun, type HarnessRunTrigger } from './harness-runs'

type Db = ReturnType<typeof getDb>

/** How many times the lock holder will pick up scopes that arrived while it was working. */
const MAX_DRAINS = 3

export interface LockedIndexResult extends IndexResult {
  /** True when another index run held the lock; the scopes were handed to it. */
  deferred: boolean
  runId: string | null
}

export async function indexHarnessWorldLocked(
  db: Db,
  options: { scopes?: HarnessScope[]; windowDays?: number; trigger?: HarnessRunTrigger; now?: Date } = {},
): Promise<LockedIndexResult> {
  const scopes = options.scopes ?? [...HARNESS_SCOPES]
  const trigger = options.trigger ?? (options.scopes ? 'incremental' : 'manual')
  const runId = await beginRun(db, { trigger, lock: 'index', now: options.now })
  if (!runId) {
    await addPendingIndexScopes(db, scopes)
    return { nodes: 0, edges: 0, byScope: {}, windowStart: '', durationMs: 0, deferred: true, runId: null }
  }
  try {
    const result = await indexHarnessWorld(db, { scopes, windowDays: options.windowDays, now: options.now })
    const drained: string[] = []
    for (let i = 0; i < MAX_DRAINS; i++) {
      const pending = (await drainPendingIndexScopes(db)).filter((s): s is HarnessScope => (HARNESS_SCOPES as readonly string[]).includes(s))
      if (pending.length === 0) break
      drained.push(...pending)
      const extra = await indexHarnessWorld(db, { scopes: pending, windowDays: options.windowDays })
      result.nodes += extra.nodes
      result.edges += extra.edges
      for (const [scope, count] of Object.entries(extra.byScope)) result.byScope[scope] = (result.byScope[scope] ?? 0) + count
    }
    await finishRun(db, runId, {
      status: 'ok',
      index: { scopes, drained, byScope: result.byScope, nodes: result.nodes, edges: result.edges, windowStart: result.windowStart },
    })
    return { ...result, deferred: false, runId }
  } catch (err) {
    await finishRun(db, runId, { status: 'failed', error: (err instanceof Error ? err.message : String(err)).slice(0, 300) }).catch(() => undefined)
    throw err
  }
}
