/**
 * Run ledger and single-flight locks for the harness (spec: harness-hardening, section B).
 *
 * Every index or reasoner run writes one `harness_runs` row. A row in `running` is the lock:
 * a second run of the same kind sees it and steps aside instead of racing the first. A run
 * that died without finishing would hold the lock forever, so a `running` row older than
 * three times the usual duration (never less than 15 minutes) is treated as abandoned.
 */
import { and, desc, eq, lt } from 'drizzle-orm'
import { harnessRuns, userSettings, type getDb } from '@ak-system/database'

type Db = ReturnType<typeof getDb>

export type HarnessRunTrigger = 'cron_full' | 'cron_hourly' | 'incremental' | 'manual' | 'replay'
export type HarnessLock = 'index' | 'reason'
export type HarnessRunStatus = 'running' | 'ok' | 'partial' | 'failed' | 'skipped_locked'
export type DetectorStatus = 'ok' | 'error' | 'skipped_dependency' | 'not_configured'

export interface DetectorRunRecord {
  name: string
  status: DetectorStatus
  ms: number
  raw: number
  truncated?: boolean
  error?: string
  note?: string
}

export interface HarnessRunCounts {
  created: number
  updated: number
  reopened: number
  retired: number
  woken: number
  pushed: number
  hiddenByCuts: number
  /** Cards on the dashboard after the read-time cuts. */
  visible: number
}

export const MIN_LOCK_ABANDON_MS = 15 * 60 * 1000
export const RUN_RETENTION_DAYS = 30
const SETTINGS_ID = 'default'

let seq = 0
function runId(now: Date): string {
  seq = (seq + 1) % 1000
  return `hr_${now.getTime()}_${seq}_${Math.random().toString(36).slice(2, 8)}`
}

/** 95th percentile of finished run durations for this lock, in ms. Null with no history. */
async function p95DurationMs(db: Db, lock: HarnessLock): Promise<number | null> {
  const rows = await db
    .select({ startedAt: harnessRuns.startedAt, finishedAt: harnessRuns.finishedAt })
    .from(harnessRuns)
    .where(and(eq(harnessRuns.lock, lock), eq(harnessRuns.status, 'ok')))
    .orderBy(desc(harnessRuns.startedAt))
    .limit(50)
  const durations = rows
    .map((r) => (r.finishedAt ? new Date(r.finishedAt).getTime() - new Date(r.startedAt).getTime() : NaN))
    .filter((ms) => Number.isFinite(ms) && ms >= 0)
    .sort((a, b) => a - b)
  if (durations.length === 0) return null
  return durations[Math.min(durations.length - 1, Math.floor(durations.length * 0.95))]
}

export async function lockAbandonMs(db: Db, lock: HarnessLock): Promise<number> {
  const p95 = await p95DurationMs(db, lock)
  return Math.max(MIN_LOCK_ABANDON_MS, p95 == null ? 0 : p95 * 3)
}

/**
 * Take the lock and open a run row. Returns null when another run holds the lock.
 * For the reasoner the refusal itself is recorded (`skipped_locked`); an index call records
 * its scopes as pending instead (see `addPendingIndexScopes`).
 */
export async function beginRun(
  db: Db,
  input: { trigger: HarnessRunTrigger; lock: HarnessLock; now?: Date },
): Promise<string | null> {
  const now = input.now ?? new Date()
  const nowIso = now.toISOString()
  const running = await db
    .select({ id: harnessRuns.id, startedAt: harnessRuns.startedAt })
    .from(harnessRuns)
    .where(and(eq(harnessRuns.lock, input.lock), eq(harnessRuns.status, 'running')))
  if (running.length > 0) {
    const abandonMs = await lockAbandonMs(db, input.lock)
    const live = running.filter((r) => now.getTime() - new Date(r.startedAt).getTime() < abandonMs)
    for (const dead of running.filter((r) => !live.includes(r))) {
      await db
        .update(harnessRuns)
        .set({ status: 'failed', finishedAt: nowIso, error: 'abandoned: the run never finished' })
        .where(eq(harnessRuns.id, dead.id))
    }
    if (live.length > 0) {
      if (input.lock === 'reason') {
        await db.insert(harnessRuns).values({
          id: runId(now),
          trigger: input.trigger,
          lock: input.lock,
          status: 'skipped_locked',
          startedAt: nowIso,
          finishedAt: nowIso,
        })
      }
      return null
    }
  }
  const id = runId(now)
  await db.insert(harnessRuns).values({ id, trigger: input.trigger, lock: input.lock, status: 'running', startedAt: nowIso })
  return id
}

export async function finishRun(
  db: Db,
  id: string,
  result: {
    status: Exclude<HarnessRunStatus, 'running' | 'skipped_locked'>
    detectors?: DetectorRunRecord[]
    index?: unknown
    counts?: Partial<HarnessRunCounts>
    model?: string | null
    error?: string | null
    now?: Date
  },
): Promise<void> {
  await db
    .update(harnessRuns)
    .set({
      status: result.status,
      finishedAt: (result.now ?? new Date()).toISOString(),
      detectorsJson: result.detectors ? JSON.stringify(result.detectors) : null,
      indexJson: result.index === undefined ? null : JSON.stringify(result.index),
      created: result.counts?.created ?? 0,
      updated: result.counts?.updated ?? 0,
      reopened: result.counts?.reopened ?? 0,
      retired: result.counts?.retired ?? 0,
      woken: result.counts?.woken ?? 0,
      pushed: result.counts?.pushed ?? 0,
      hiddenByCuts: result.counts?.hiddenByCuts ?? 0,
      visible: result.counts?.visible ?? 0,
      model: result.model ?? null,
      error: result.error ?? null,
    })
    .where(eq(harnessRuns.id, id))
}

/** Add to the `pushed` count of a finished run: delivery happens after the run row is closed. */
export async function recordRunPushed(db: Db, id: string, pushed: number, error?: string): Promise<void> {
  if (pushed <= 0 && !error) return
  const [row] = await db.select({ pushed: harnessRuns.pushed, error: harnessRuns.error }).from(harnessRuns).where(eq(harnessRuns.id, id))
  if (!row) return
  await db
    .update(harnessRuns)
    .set({ pushed: row.pushed + Math.max(0, pushed), error: error ? [row.error, error].filter(Boolean).join(' · ') : row.error })
    .where(eq(harnessRuns.id, id))
}

export async function pruneRuns(db: Db, now = new Date()): Promise<void> {
  const cutoff = new Date(now.getTime() - RUN_RETENTION_DAYS * 86400000).toISOString()
  await db.delete(harnessRuns).where(lt(harnessRuns.startedAt, cutoff))
}

export interface StoredRun {
  id: string
  trigger: string
  lock: string
  status: string
  startedAt: string
  finishedAt: string | null
  detectors: DetectorRunRecord[]
  index: unknown
  counts: HarnessRunCounts
  model: string | null
  error: string | null
}

function parseJson<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback
  try {
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

export async function listRuns(db: Db, options: { limit?: number; lock?: HarnessLock } = {}): Promise<StoredRun[]> {
  const rows = await db
    .select()
    .from(harnessRuns)
    .where(options.lock ? eq(harnessRuns.lock, options.lock) : undefined)
    .orderBy(desc(harnessRuns.startedAt))
    .limit(options.limit ?? 20)
  return rows.map((r) => ({
    id: r.id,
    trigger: r.trigger,
    lock: r.lock,
    status: r.status,
    startedAt: r.startedAt,
    finishedAt: r.finishedAt,
    detectors: parseJson<DetectorRunRecord[]>(r.detectorsJson, []),
    index: parseJson<unknown>(r.indexJson, null),
    counts: {
      created: r.created,
      updated: r.updated,
      reopened: r.reopened,
      retired: r.retired,
      woken: r.woken,
      pushed: r.pushed,
      hiddenByCuts: r.hiddenByCuts,
      visible: r.visible ?? 0,
    },
    model: r.model,
    error: r.error,
  }))
}

// ─── Harness state, read from the ledger ───────────────────────────────────

export const STALE_REASON_HOURS = 8
/** The same detector failing this many runs in a row, or for this long, is a degraded harness. */
export const DEGRADED_RUNS = 3
export const DEGRADED_HOURS = 6

export type HarnessState = 'never_ran' | 'active' | 'clear' | 'stale' | 'degraded'

export interface HarnessRunState {
  state: HarnessState
  /** Last reasoner run that finished `ok` or `partial`. */
  lastReasonedAt: string | null
  lastRunStatus: string | null
  /** Detectors in `error` for 3 consecutive runs or 6 hours. */
  failingDetectors: string[]
}

/**
 * What the last runs say about the harness. `openCount` is the number of open live cards,
 * which only decides between `active` and `clear`.
 */
export async function harnessRunState(db: Db, openCount: number, now = new Date()): Promise<HarnessRunState> {
  const runs = (await listRuns(db, { limit: 12, lock: 'reason' })).filter((r) => r.status !== 'skipped_locked' && r.status !== 'running')
  if (runs.length === 0) return { state: 'never_ran', lastReasonedAt: null, lastRunStatus: null, failingDetectors: [] }

  const lastGood = runs.find((r) => r.status === 'ok' || r.status === 'partial')
  const lastReasonedAt = lastGood?.finishedAt ?? lastGood?.startedAt ?? null
  const failingDetectors = degradedDetectors(runs, now)
  const ageMs = lastReasonedAt ? now.getTime() - new Date(lastReasonedAt).getTime() : Infinity

  let state: HarnessState
  if (ageMs > STALE_REASON_HOURS * 3600000) state = 'stale'
  else if (failingDetectors.length > 0) state = 'degraded'
  else state = openCount > 0 ? 'active' : 'clear'
  return { state, lastReasonedAt, lastRunStatus: runs[0].status, failingDetectors }
}

/** Runs are newest first. A detector counts when its error streak reaches the newest run. */
export function degradedDetectors(runs: Pick<StoredRun, 'startedAt' | 'detectors'>[], now: Date): string[] {
  if (runs.length === 0) return []
  const names = new Set(runs[0].detectors.filter((d) => d.status === 'error').map((d) => d.name))
  const out: string[] = []
  for (const name of names) {
    let streak = 0
    let oldest = runs[0].startedAt
    for (const run of runs) {
      const record = run.detectors.find((d) => d.name === name)
      if (!record || record.status !== 'error') break
      streak++
      oldest = run.startedAt
    }
    const hours = (now.getTime() - new Date(oldest).getTime()) / 3600000
    if (streak >= DEGRADED_RUNS || hours >= DEGRADED_HOURS) out.push(name)
  }
  return out.sort()
}

// ─── Index scopes requested while the index lock was held ──────────────────

async function readPending(db: Db): Promise<string[]> {
  const [row] = await db
    .select({ pending: userSettings.harnessIndexPendingScopes })
    .from(userSettings)
    .where(eq(userSettings.id, SETTINGS_ID))
    .limit(1)
  const parsed = parseJson<unknown>(row?.pending ?? null, [])
  return Array.isArray(parsed) ? parsed.filter((s): s is string => typeof s === 'string') : []
}

async function writePending(db: Db, scopes: string[]): Promise<void> {
  const value = scopes.length > 0 ? JSON.stringify(scopes) : null
  const nowIso = new Date().toISOString()
  const [row] = await db.select({ id: userSettings.id }).from(userSettings).where(eq(userSettings.id, SETTINGS_ID)).limit(1)
  if (row) {
    await db.update(userSettings).set({ harnessIndexPendingScopes: value }).where(eq(userSettings.id, SETTINGS_ID))
  } else {
    await db.insert(userSettings).values({ id: SETTINGS_ID, harnessIndexPendingScopes: value, updatedAt: nowIso })
  }
}

/** A sync asked for a re-index while another index was running: remember the scopes for the holder. */
export async function addPendingIndexScopes(db: Db, scopes: string[]): Promise<void> {
  const merged = [...new Set([...(await readPending(db)), ...scopes])]
  await writePending(db, merged)
}

/** Take and clear the pending scopes. The lock holder calls this before releasing. */
export async function drainPendingIndexScopes(db: Db): Promise<string[]> {
  const pending = await readPending(db)
  if (pending.length > 0) await writePending(db, [])
  return pending
}
