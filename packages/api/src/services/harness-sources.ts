/**
 * Is each input of the harness alive? (spec: harness-sources-and-coverage, section A)
 *
 * A detector reasons over what the syncs brought in. When a sync stops, its table simply
 * stops changing, and "nothing new" is indistinguishable from "nothing happened" — unless the
 * sync leaves a stamp each time it succeeds. Every sync writes one; every detector reads the
 * ones it depends on before it says anything.
 */
import { eq } from 'drizzle-orm'
import { userSettings, type getDb } from '@ak-system/database'

type Db = ReturnType<typeof getDb>

const SETTINGS_ID = 'default'
const HOUR_MS = 3600000

export const HARNESS_SOURCES = ['calendar', 'gmail', 'outlook_mail', 'slack', 'teams', 'whatsapp', 'notion', 'bank'] as const
export type HarnessSource = (typeof HARNESS_SOURCES)[number]

/** How old a source's last success may be before it is stale. The Mac-bridge sources sleep with the Mac. */
export const SOURCE_LIMIT_HOURS: Record<HarnessSource, number> = {
  calendar: 6,
  gmail: 6,
  notion: 6,
  whatsapp: 24,
  outlook_mail: 72,
  slack: 72,
  teams: 72,
  bank: 7 * 24,
}

export type SourceState = 'ok' | 'stale' | 'never'

export interface SourceStamp {
  lastOkAt: string | null
  lastAttemptAt: string | null
  lastError: string | null
}

export interface SourceStatus extends SourceStamp {
  source: HarnessSource
  state: SourceState
  limitHours: number
}

type Stamps = Partial<Record<HarnessSource, SourceStamp>>

async function readStamps(db: Db): Promise<Stamps> {
  const [row] = await db.select({ raw: userSettings.harnessSourceStamps }).from(userSettings).where(eq(userSettings.id, SETTINGS_ID)).limit(1)
  if (!row?.raw) return {}
  try {
    const parsed = JSON.parse(row.raw)
    return parsed && typeof parsed === 'object' ? (parsed as Stamps) : {}
  } catch {
    return {}
  }
}

async function writeStamps(db: Db, stamps: Stamps): Promise<void> {
  const value = JSON.stringify(stamps)
  const [row] = await db.select({ id: userSettings.id }).from(userSettings).where(eq(userSettings.id, SETTINGS_ID)).limit(1)
  if (row) await db.update(userSettings).set({ harnessSourceStamps: value }).where(eq(userSettings.id, SETTINGS_ID))
  else await db.insert(userSettings).values({ id: SETTINGS_ID, harnessSourceStamps: value, updatedAt: new Date().toISOString() })
}

/** The sync finished and brought (or confirmed) data. Never throws: a stamp must not fail a sync. */
export async function markSourceOk(db: Db, source: HarnessSource, at = new Date()): Promise<void> {
  try {
    const stamps = await readStamps(db)
    const iso = at.toISOString()
    stamps[source] = { lastOkAt: iso, lastAttemptAt: iso, lastError: null }
    await writeStamps(db, stamps)
  } catch (err) {
    console.warn(`[harness-sources] could not stamp ${source}`, err)
  }
}

/** The sync ran and failed. The last success is kept, so the source ages toward stale. */
export async function markSourceFailed(db: Db, source: HarnessSource, error: string, at = new Date()): Promise<void> {
  try {
    const stamps = await readStamps(db)
    stamps[source] = { lastOkAt: stamps[source]?.lastOkAt ?? null, lastAttemptAt: at.toISOString(), lastError: error.slice(0, 300) }
    await writeStamps(db, stamps)
  } catch (err) {
    console.warn(`[harness-sources] could not stamp ${source}`, err)
  }
}

export function sourceState(stamp: SourceStamp | undefined, source: HarnessSource, now: Date): SourceState {
  if (!stamp?.lastOkAt) return 'never'
  const age = now.getTime() - new Date(stamp.lastOkAt).getTime()
  return age > SOURCE_LIMIT_HOURS[source] * HOUR_MS ? 'stale' : 'ok'
}

export async function readSources(db: Db, now = new Date()): Promise<SourceStatus[]> {
  const stamps = await readStamps(db)
  return HARNESS_SOURCES.map((source) => ({
    source,
    lastOkAt: stamps[source]?.lastOkAt ?? null,
    lastAttemptAt: stamps[source]?.lastAttemptAt ?? null,
    lastError: stamps[source]?.lastError ?? null,
    state: sourceState(stamps[source], source, now),
    limitHours: SOURCE_LIMIT_HOURS[source],
  }))
}

export type SourceStates = Record<HarnessSource, SourceState>

export async function readSourceStates(db: Db, now = new Date()): Promise<SourceStates> {
  const out = {} as SourceStates
  for (const s of await readSources(db, now)) out[s.source] = s.state
  return out
}

export interface SourceNeeds {
  /** Every one of these must be fresh. */
  requires?: HarnessSource[]
  /** At least one of these must be fresh. */
  requiresAny?: HarnessSource[]
  /** Used when fresh; a detector must not read a stale one as silence. */
  optional?: HarnessSource[]
}

export type SourceVerdict =
  | { run: true }
  | { run: false; status: 'skipped_dependency' | 'not_configured'; reason: string }

/**
 * May a detector run on these sources? A required source that was never seen means the feature
 * is not set up (`not_configured`); one that went stale means the harness is blind (`skipped_dependency`).
 */
export function checkSources(needs: SourceNeeds, states: SourceStates): SourceVerdict {
  for (const source of needs.requires ?? []) {
    if (states[source] === 'never') return { run: false, status: 'not_configured', reason: `${source}: never synced` }
    if (states[source] === 'stale') return { run: false, status: 'skipped_dependency', reason: `${source}: stale` }
  }
  const any = needs.requiresAny ?? []
  if (any.length > 0 && !any.some((source) => states[source] === 'ok')) {
    const everSeen = any.some((source) => states[source] !== 'never')
    return everSeen
      ? { run: false, status: 'skipped_dependency', reason: `${any.join(' / ')}: stale` }
      : { run: false, status: 'not_configured', reason: `${any.join(' / ')}: never synced` }
  }
  return { run: true }
}
