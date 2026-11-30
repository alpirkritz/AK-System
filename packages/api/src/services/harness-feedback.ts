/**
 * The owner's levers over the harness (spec: harness-hardening, sections F and G):
 * mutes ("never about this person"), detector modes (live / shadow / off), and the
 * per-kind numbers that say whether a detector earns its place.
 */
import { and, eq, gte, inArray } from 'drizzle-orm'
import { harnessInsights, harnessMutes, harnessRuns, people, projects, userSettings, type getDb } from '@ak-system/database'
import { localDay } from '../lib/local-day'
import { KIND_REGISTRY, kindConfig, type InsightMode, type InsightTier } from './harness-registry'

type Db = ReturnType<typeof getDb>

const SETTINGS_ID = 'default'
const DAY_MS = 86400000

// ─── Mutes ─────────────────────────────────────────────────────────────────

export interface HarnessMuteRow {
  id: string
  kind: string
  entityNodeId: string
  label: string
  createdAt: string
}

/** `kind|entityNodeId` for every mute. Loaded once per run. */
export async function loadMuteSet(db: Db): Promise<Set<string>> {
  const rows = await db.select({ kind: harnessMutes.kind, entityNodeId: harnessMutes.entityNodeId }).from(harnessMutes)
  return new Set(rows.map((r) => `${r.kind}|${r.entityNodeId}`))
}

export function isMuted(mutes: Set<string>, kind: string, entityNodeId: string | null | undefined): boolean {
  return !!entityNodeId && mutes.has(`${kind}|${entityNodeId}`)
}

export async function addMute(db: Db, kind: string, entityNodeId: string, now = new Date()): Promise<void> {
  const [existing] = await db
    .select({ id: harnessMutes.id })
    .from(harnessMutes)
    .where(and(eq(harnessMutes.kind, kind), eq(harnessMutes.entityNodeId, entityNodeId)))
  if (existing) return
  await db.insert(harnessMutes).values({
    id: `hm_${now.getTime()}_${Math.random().toString(36).slice(2, 8)}`,
    kind,
    entityNodeId,
    createdAt: now.toISOString(),
  })
}

export async function removeMute(db: Db, id: string): Promise<boolean> {
  const [row] = await db.select({ id: harnessMutes.id }).from(harnessMutes).where(eq(harnessMutes.id, id))
  if (!row) return false
  await db.delete(harnessMutes).where(eq(harnessMutes.id, id))
  return true
}

export async function listMutes(db: Db): Promise<HarnessMuteRow[]> {
  const rows = await db.select().from(harnessMutes)
  const idsOf = (prefix: string) => rows.filter((r) => r.entityNodeId.startsWith(prefix)).map((r) => r.entityNodeId.slice(prefix.length))
  const personIds = idsOf('person:')
  const projectIds = idsOf('project:')
  const names = new Map<string, string>()
  if (personIds.length > 0) {
    for (const p of await db.select({ id: people.id, name: people.name }).from(people).where(inArray(people.id, personIds))) names.set(`person:${p.id}`, p.name)
  }
  if (projectIds.length > 0) {
    for (const p of await db.select({ id: projects.id, name: projects.name }).from(projects).where(inArray(projects.id, projectIds))) names.set(`project:${p.id}`, p.name)
  }
  return rows
    .map((r) => ({ id: r.id, kind: r.kind, entityNodeId: r.entityNodeId, label: names.get(r.entityNodeId) ?? r.entityNodeId, createdAt: r.createdAt }))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

/** Two people became one: the mutes follow the person who stays. */
export async function repointMutes(db: Db, fromPersonId: string, toPersonId: string): Promise<void> {
  const from = `person:${fromPersonId}`
  const to = `person:${toPersonId}`
  const rows = await db.select().from(harnessMutes).where(eq(harnessMutes.entityNodeId, from))
  if (rows.length === 0) return
  const taken = new Set((await db.select({ kind: harnessMutes.kind }).from(harnessMutes).where(eq(harnessMutes.entityNodeId, to))).map((r) => r.kind))
  for (const row of rows) {
    if (taken.has(row.kind)) await db.delete(harnessMutes).where(eq(harnessMutes.id, row.id))
    else await db.update(harnessMutes).set({ entityNodeId: to }).where(eq(harnessMutes.id, row.id))
  }
}

// ─── Detector modes ────────────────────────────────────────────────────────

export type DetectorMode = InsightMode | 'off'

function parseModes(raw: string | null | undefined): Record<string, DetectorMode> {
  if (!raw) return {}
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>
    const out: Record<string, DetectorMode> = {}
    for (const [kind, mode] of Object.entries(parsed ?? {})) {
      if (mode === 'live' || mode === 'shadow' || mode === 'off') out[kind] = mode
    }
    return out
  } catch {
    return {}
  }
}

/** The owner's overrides only. A kind that is not here runs in its registry default. */
export async function readDetectorModeOverrides(db: Db): Promise<Record<string, DetectorMode>> {
  const [row] = await db.select({ modes: userSettings.harnessDetectorModes }).from(userSettings).where(eq(userSettings.id, SETTINGS_ID)).limit(1)
  return parseModes(row?.modes)
}

export function effectiveMode(overrides: Record<string, DetectorMode>, kind: string): DetectorMode {
  return overrides[kind] ?? kindConfig(kind).mode
}

export async function setDetectorMode(db: Db, kind: string, mode: DetectorMode, now = new Date()): Promise<void> {
  const overrides = await readDetectorModeOverrides(db)
  if (mode === kindConfig(kind).mode) delete overrides[kind]
  else overrides[kind] = mode
  const value = Object.keys(overrides).length > 0 ? JSON.stringify(overrides) : null
  const nowIso = now.toISOString()
  const [row] = await db.select({ id: userSettings.id }).from(userSettings).where(eq(userSettings.id, SETTINGS_ID)).limit(1)
  if (row) await db.update(userSettings).set({ harnessDetectorModes: value }).where(eq(userSettings.id, SETTINGS_ID))
  else await db.insert(userSettings).values({ id: SETTINGS_ID, harnessDetectorModes: value, updatedAt: nowIso })
  // Take effect now, not at the next run: cards of the kind appear on, or leave, the dashboard at once.
  if (mode === 'off') {
    await db
      .update(harnessInsights)
      .set({ status: 'retired', closedBy: 'system', closedReason: 'condition_cleared', resolvedAt: nowIso, snoozedUntil: null, updatedAt: nowIso })
      .where(and(eq(harnessInsights.kind, kind), inArray(harnessInsights.status, ['open', 'snoozed'])))
  } else {
    await db.update(harnessInsights).set({ mode }).where(eq(harnessInsights.kind, kind))
  }
}

// ─── Does a detector earn its place? ───────────────────────────────────────

export const STATS_WINDOW_DAYS = 30
/** A card left untouched this long after it was shown, then closed by the system, was ignored. */
export const IGNORED_AFTER_HOURS = 48
export const SUGGEST_SHADOW_MIN_SHOWN = 15
export const SUGGEST_SHADOW_RATE = 0.1

export interface DetectorStat {
  kind: string
  tier: InsightTier
  mode: DetectorMode
  defaultMode: InsightMode
  /** Cards put in front of the owner in the window. */
  shown: number
  acted: number
  dismissed: number
  ignored: number
  /** acted / (acted + dismissed + ignored); null with nothing to divide by. */
  usefulRate: number | null
  open: number
  /** Enough cards, almost none useful: the owner should consider shadow. Never applied automatically. */
  suggestShadow: boolean
  /** Shadow evidence (spec: harness-new-insights). Days since the kind's first shadow card. */
  shadowDays: number
  shadowCards14d: number
  /** Shadow cards the owner judged, and the share judged useful. */
  judged: number
  usefulShare: number | null
  /** May this shadow kind be switched to live through the gate? Always true for a kind that is not in shadow. */
  promotable: boolean
  promotionBlockedBy: string | null
}

/** The gate a shadow kind passes before it may go live. */
export const PROMOTION_MIN_DAYS = 14
export const PROMOTION_MIN_JUDGED = 5
export const PROMOTION_MIN_USEFUL = 0.6
/** Above this many visible cards a day, a new live kind must replace one. */
export const VISIBLE_LIMIT = 10

export function promotionBlock(evidence: { shadowDays: number; judged: number; usefulShare: number | null }): string | null {
  if (evidence.shadowDays < PROMOTION_MIN_DAYS) return `במצב שקט ${evidence.shadowDays} ימים מתוך ${PROMOTION_MIN_DAYS}`
  if (evidence.judged < PROMOTION_MIN_JUDGED) return `נשפטו ${evidence.judged} כרטיסים מתוך ${PROMOTION_MIN_JUDGED}`
  if ((evidence.usefulShare ?? 0) < PROMOTION_MIN_USEFUL) return `${Math.round((evidence.usefulShare ?? 0) * 100)}% מועילים, נדרשים ${Math.round(PROMOTION_MIN_USEFUL * 100)}%`
  return null
}

export async function detectorStats(db: Db, now = new Date()): Promise<DetectorStat[]> {
  const since = new Date(now.getTime() - STATS_WINDOW_DAYS * DAY_MS).toISOString()
  const overrides = await readDetectorModeOverrides(db)
  const rows = await db
    .select({
      kind: harnessInsights.kind,
      status: harnessInsights.status,
      closedBy: harnessInsights.closedBy,
      resolvedAt: harnessInsights.resolvedAt,
      firstShownAt: harnessInsights.firstShownAt,
      mode: harnessInsights.mode,
      createdAt: harnessInsights.createdAt,
      lastFiredAt: harnessInsights.lastFiredAt,
      shadowVerdict: harnessInsights.shadowVerdict,
    })
    .from(harnessInsights)
  const recent = new Date(now.getTime() - 14 * DAY_MS).toISOString()
  const blank = () => ({ shown: 0, acted: 0, dismissed: 0, ignored: 0, open: 0, shadowSince: null as string | null, shadowCards14d: 0, judged: 0, useful: 0 })
  const tally = new Map<string, ReturnType<typeof blank>>()
  const entry = (kind: string) => {
    let e = tally.get(kind)
    if (!e) tally.set(kind, (e = blank()))
    return e
  }
  for (const kind of Object.keys(KIND_REGISTRY)) entry(kind)
  for (const r of rows) {
    const e = entry(r.kind)
    if (r.mode === 'shadow' || r.shadowVerdict) {
      if (!e.shadowSince || r.createdAt < e.shadowSince) e.shadowSince = r.createdAt
      if ((r.lastFiredAt ?? r.createdAt) >= recent) e.shadowCards14d++
    }
    // A verdict stays with the card after it retires or goes live: it is evidence about the kind.
    if (r.shadowVerdict) {
      e.judged++
      if (r.shadowVerdict === 'useful') e.useful++
    }
    if (r.status === 'open') e.open++
    if (r.firstShownAt && r.firstShownAt >= since) e.shown++
    if (!r.resolvedAt || r.resolvedAt < since) continue
    if (r.closedBy === 'owner') {
      if (r.status === 'acted') e.acted++
      else if (r.status === 'dismissed') e.dismissed++
    } else if (r.closedBy === 'system' && r.firstShownAt) {
      const waited = new Date(r.resolvedAt).getTime() - new Date(r.firstShownAt).getTime()
      if (waited >= IGNORED_AFTER_HOURS * 3600000) e.ignored++
    }
  }
  return [...tally.entries()]
    .map(([kind, e]) => {
      const total = e.acted + e.dismissed + e.ignored
      const usefulRate = total > 0 ? e.acted / total : null
      const mode = effectiveMode(overrides, kind)
      const shadowDays = e.shadowSince ? Math.floor((now.getTime() - new Date(e.shadowSince).getTime()) / DAY_MS) : 0
      const usefulShare = e.judged > 0 ? e.useful / e.judged : null
      // The gate is for kinds that start in shadow because they are unproven. A kind that is live by
      // default and was moved to shadow by the owner can be switched back freely.
      const unproven = mode === 'shadow' && kindConfig(kind).mode === 'shadow'
      const promotionBlockedBy = unproven ? promotionBlock({ shadowDays, judged: e.judged, usefulShare }) : null
      return {
        kind,
        tier: kindConfig(kind).tier,
        mode,
        defaultMode: kindConfig(kind).mode,
        shown: e.shown,
        acted: e.acted,
        dismissed: e.dismissed,
        ignored: e.ignored,
        open: e.open,
        shadowDays,
        shadowCards14d: e.shadowCards14d,
        judged: e.judged,
        usefulShare,
        promotable: promotionBlockedBy === null,
        promotionBlockedBy,
        usefulRate,
        suggestShadow: mode === 'live' && e.shown >= SUGGEST_SHADOW_MIN_SHOWN && usefulRate != null && usefulRate < SUGGEST_SHADOW_RATE,
      }
    })
    .sort((a, b) => b.shown - a.shown || a.kind.localeCompare(b.kind))
}

// ─── "Never about this person / project" from a card ───────────────────────

/** Who or what a card can be muted for: its person, or its single project. Null when neither applies. */
export function muteTargetOf(card: { personId: string | null; sources: { nodeId: string; kind: string; label: string }[] }): { entityNodeId: string; label: string } | null {
  if (card.personId) {
    const person = card.sources.find((s) => s.nodeId === `person:${card.personId}`)
    return { entityNodeId: `person:${card.personId}`, label: person?.label ?? '' }
  }
  const projectSources = card.sources.filter((s) => s.kind === 'project')
  return projectSources.length === 1 ? { entityNodeId: projectSources[0].nodeId, label: projectSources[0].label } : null
}

export async function muteInsightEntity(db: Db, insightId: string, now = new Date()): Promise<{ entityNodeId: string; label: string } | null> {
  const [row] = await db
    .select({ kind: harnessInsights.kind, personId: harnessInsights.personId, sources: harnessInsights.sources })
    .from(harnessInsights)
    .where(eq(harnessInsights.id, insightId))
  if (!row) return null
  let sources: { nodeId: string; kind: string; label: string }[] = []
  try {
    const parsed = JSON.parse(row.sources ?? '[]')
    if (Array.isArray(parsed)) sources = parsed
  } catch {
    /* no readable sources: only a person mute is possible */
  }
  const target = muteTargetOf({ personId: row.personId, sources })
  if (!target) return null
  await addMute(db, row.kind, target.entityNodeId, now)
  return target
}

// ─── Shadow verdicts and the promotion gate (spec: harness-new-insights) ───

export type ShadowVerdict = 'useful' | 'not_useful'

/** The owner's judgement of one shadow card. Null clears it. Only shadow cards can be judged. */
export async function judgeShadowInsight(db: Db, id: string, verdict: ShadowVerdict | null, now = new Date()): Promise<'ok' | 'not_found' | 'not_shadow'> {
  const [row] = await db.select({ mode: harnessInsights.mode }).from(harnessInsights).where(eq(harnessInsights.id, id))
  if (!row) return 'not_found'
  if (row.mode !== 'shadow') return 'not_shadow'
  await db
    .update(harnessInsights)
    .set({ shadowVerdict: verdict, shadowVerdictAt: verdict ? now.toISOString() : null })
    .where(eq(harnessInsights.id, id))
  return 'ok'
}

/**
 * Median of visible dashboard cards per local day: for each day, what the last reasoner run of
 * that day left on the dashboard. Null with no runs in the window.
 */
export async function visibleMedian(db: Db, days = 14, now = new Date()): Promise<number | null> {
  const since = new Date(now.getTime() - days * DAY_MS).toISOString()
  const runs = await db
    .select({ startedAt: harnessRuns.startedAt, visible: harnessRuns.visible, status: harnessRuns.status })
    .from(harnessRuns)
    .where(and(eq(harnessRuns.lock, 'reason'), gte(harnessRuns.startedAt, since)))
  const lastOfDay = new Map<string, { at: string; visible: number }>()
  for (const run of runs) {
    if (run.status !== 'ok' && run.status !== 'partial') continue
    const day = localDay(run.startedAt)
    const cur = lastOfDay.get(day)
    if (!cur || run.startedAt > cur.at) lastOfDay.set(day, { at: run.startedAt, visible: run.visible })
  }
  const values = [...lastOfDay.values()].map((v) => v.visible).sort((a, b) => a - b)
  if (values.length === 0) return null
  const mid = Math.floor(values.length / 2)
  return values.length % 2 === 1 ? values[mid] : (values[mid - 1] + values[mid]) / 2
}

export type ModeChange =
  | { ok: true }
  | { ok: false; reason: 'gate'; message: string }
  | { ok: false; reason: 'over_limit'; message: string; median: number }

/**
 * Switch a kind's mode through the rules: a shadow kind goes live only with enough evidence, and
 * while the dashboard is over its limit a new live kind comes with one that leaves. `override`
 * is the owner saying "do it anyway"; `demoteKind` is the kind that moves to shadow in exchange.
 */
export async function changeDetectorMode(
  db: Db,
  input: { kind: string; mode: DetectorMode; override?: boolean; demoteKind?: string },
  now = new Date(),
): Promise<ModeChange> {
  const stat = (await detectorStats(db, now)).find((s) => s.kind === input.kind)
  const goingLive = input.mode === 'live' && stat?.mode !== 'live'
  if (goingLive && !input.override) {
    if (stat?.mode === 'shadow' && stat.promotionBlockedBy) return { ok: false, reason: 'gate', message: stat.promotionBlockedBy }
    const median = await visibleMedian(db, 14, now)
    if (median != null && median > VISIBLE_LIMIT && !input.demoteKind) {
      return { ok: false, reason: 'over_limit', message: `חציון של ${median} כרטיסים ביום, מעל ${VISIBLE_LIMIT}`, median }
    }
  }
  if (goingLive && input.demoteKind && input.demoteKind !== input.kind) await setDetectorMode(db, input.demoteKind, 'shadow', now)
  await setDetectorMode(db, input.kind, input.mode, now)
  return { ok: true }
}
