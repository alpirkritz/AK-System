/**
 * Insight lifecycle (spec: harness-hardening, section A).
 *
 * A row in `harness_insights` is one condition, identified by `dedupeKey`. Each time the
 * condition holds after having been closed is a new episode of the same row. The rules:
 *
 *   - Only a detector that ran cleanly and did not see the condition may clear a card.
 *     A failed, skipped or truncated detector says nothing, and nothing is retired on its word.
 *   - A card the system retired comes back as soon as the condition fires again.
 *   - A card the owner closed stays closed through a cooldown, then comes back only when
 *     something material changed (per kind: a new item, enough new items, or simply still true).
 *   - A card the owner called wrong never comes back for the same items.
 *
 * `planLifecycle` is pure: rows and detector output in, a list of actions out. `applyLifecycle`
 * writes them. Ranking and capping are not done here; they happen when the list is read.
 */
import { createHash } from 'node:crypto'
import { eq, inArray, isNotNull, like, or } from 'drizzle-orm'
import { commitments, harnessInsights, meetings, projects, salesDocuments, userSettings, type getDb } from '@ak-system/database'

/** Entity kinds whose ids can be checked for existence. Ids of other kinds are kept as they are. */
const EXISTENCE = { commitment: commitments, meeting: meetings, project: projects, invoice: salesDocuments } as const
import { CONSTANT_KEY_KINDS, kindConfig, type KindConfig } from './harness-registry'

type Db = ReturnType<typeof getDb>

const DAY_MS = 86400000
const SETTINGS_ID = 'default'
/** A card retired for less than this long keeps its "already notified" mark when it returns. */
export const RENOTIFY_AFTER_RETIRED_MS = 24 * 3600000
export const CLEAR_RUNS_TO_RETIRE = 2

export interface LifecycleSource {
  nodeId: string
  kind: string
  label: string
}

/** A detector draft with the fields the lifecycle needs filled in. */
export interface LifecycleDraft {
  kind: string
  title: string
  body: string
  severity: 'info' | 'attention' | 'urgent'
  score: number
  personId: string | null
  sources: LifecycleSource[]
  dedupeKey: string
  ttlDays: number
  materialKey: string[]
  facts: string[]
}

export interface LifecycleRow {
  id: string
  kind: string
  dedupeKey: string
  status: string
  severity: string
  title: string
  body: string
  score: number
  factsHash: string | null
  materialKey: string[]
  /** Null = unknown (closed before the lifecycle recorded what was closed). */
  closedMaterialKey: string[] | null
  closedBy: string | null
  closedReason: string | null
  resolvedAt: string | null
  updatedAt: string
  snoozedUntil: string | null
  expiresAt: string | null
  clearStreak: number
  episode: number
  notifiedAt: string | null
}

/** What this run knows about a kind. A kind with no entry was not evaluated at all. */
export interface KindRunStatus {
  ok: boolean
  truncated: boolean
}

/** An owner close recorded under a key this card used to have. */
export interface LegacyClose {
  closedAt: string
  /** What was closed then. Absent = everything the card is about now. */
  closedIds?: string[]
}

export type LifecycleAction =
  | { type: 'insert'; draft: LifecycleDraft; closed?: { resolvedAt: string }; closedMaterialKey?: string[] }
  | { type: 'refresh'; row: LifecycleRow; draft: LifecycleDraft }
  | { type: 'reopen'; row: LifecycleRow; draft: LifecycleDraft; clearNotified: boolean }
  | { type: 'touch'; row: LifecycleRow; draft: LifecycleDraft }
  | { type: 'snooze_refresh'; row: LifecycleRow; draft: LifecycleDraft }
  | { type: 'wake'; row: LifecycleRow; draft: LifecycleDraft }
  | { type: 'streak'; row: LifecycleRow; clearStreak: number }
  | { type: 'retire'; row: LifecycleRow; reason: 'condition_cleared' | 'expired' }

export function parseIdList(raw: string | null | undefined): string[] | null {
  if (raw == null) return null
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : null
  } catch {
    return null
  }
}

/** Entity ids a card is about, when the detector did not name them: every source that is not the person. */
export function defaultMaterialKey(sources: { nodeId: string }[]): string[] {
  return [...new Set(sources.map((s) => s.nodeId).filter((id) => id && !id.startsWith('person:')))].sort()
}

/** Digit sequences in the card text. The phrasing guard only lets the model use these. */
export function factTokens(text: string): string[] {
  return [...new Set(text.match(/\d+(?:[.,:]\d+)*/g) ?? [])]
}

/** A day counter moves every day; bucketing keeps the hash still inside a week or so. */
function bucketDays(n: number): string {
  if (n >= 30) return '30+'
  if (n >= 21) return '21'
  if (n >= 14) return '14'
  if (n >= 7) return '7'
  return '<7'
}

/** What a draft asserts, independent of wording. Same hash → no need to phrase again. */
export function insightFactsHash(d: Pick<LifecycleDraft, 'kind' | 'severity' | 'materialKey' | 'title' | 'body'>): string {
  const text = `${d.title}\n${d.body}`
  const dayCounters = new Set<string>()
  const bucketed = text.replace(/(\d+)\s+ימים/g, (_, n: string) => {
    dayCounters.add(bucketDays(Number(n)))
    return ''
  })
  const tokens = [...factTokens(bucketed), ...[...dayCounters].map((b) => `days:${b}`)].sort()
  return createHash('sha1')
    .update(JSON.stringify([d.kind, d.severity, [...d.materialKey].sort(), tokens]))
    .digest('hex')
    .slice(0, 16)
}

function isOwnerClosed(row: LifecycleRow): boolean {
  return (row.status === 'acted' || row.status === 'dismissed') && row.closedBy !== 'system'
}

function freshIds(current: string[], closed: string[] | null): string[] {
  if (!closed) return current
  const seen = new Set(closed)
  return current.filter((id) => !seen.has(id))
}

/** May a card the owner closed come back now? */
export function ownerClosedReopens(row: LifecycleRow, draft: LifecycleDraft, cfg: KindConfig, now: Date): boolean {
  const closed = row.closedMaterialKey
  const fresh = freshIds(draft.materialKey, closed)
  if (row.closedReason === 'wrong' && fresh.length === 0) return false
  const closedAt = new Date(row.resolvedAt ?? row.updatedAt).getTime()
  if (Number.isFinite(closedAt) && now.getTime() - closedAt < cfg.cooldownDays * DAY_MS) return false
  if (row.closedReason === 'wrong') return fresh.length > 0
  if (cfg.reopenOn === 'cooldown_only') return true
  if (closed == null) return true
  if (cfg.reopenOn === 'threshold') return fresh.length >= Math.max(3, Math.ceil(closed.length * 0.5))
  return fresh.length > 0
}

/** Should a snoozed card wake before its time? Compared against what the card held when it was snoozed. */
function snoozeWakesEarly(row: LifecycleRow, draft: LifecycleDraft, cfg: KindConfig): boolean {
  if (draft.severity === 'urgent' && row.severity !== 'urgent') return true
  if (cfg.reopenOn === 'cooldown_only') return false
  const fresh = freshIds(draft.materialKey, row.materialKey)
  if (cfg.reopenOn === 'threshold') return fresh.length >= Math.max(3, Math.ceil(row.materialKey.length * 0.5))
  return fresh.length > 0
}

/**
 * Decide what happens to every row touched by this run.
 * `drafts` is the raw detector output, before any ranking or cap.
 */
export function planLifecycle(
  rows: LifecycleRow[],
  drafts: LifecycleDraft[],
  kindStatus: Map<string, KindRunStatus>,
  now: Date,
  legacy: Map<string, LegacyClose> = new Map(),
): LifecycleAction[] {
  const actions: LifecycleAction[] = []
  const byKey = new Map(rows.map((r) => [r.dedupeKey, r]))
  const fired = new Set<string>()

  for (const draft of drafts) {
    if (fired.has(draft.dedupeKey)) continue
    fired.add(draft.dedupeKey)
    const cfg = kindConfig(draft.kind)
    const row = byKey.get(draft.dedupeKey)
    if (!row) {
      const old = legacy.get(draft.dedupeKey)
      if (!old) {
        actions.push({ type: 'insert', draft })
        continue
      }
      // The card is new but the owner already answered it under its old key. Judge it as if this
      // row had been closed then: it starts closed unless its own rule says it may return.
      const closedIds = old.closedIds ?? draft.materialKey
      const asClosed: LifecycleRow = {
        id: '', kind: draft.kind, dedupeKey: draft.dedupeKey, status: 'dismissed', severity: draft.severity, title: '', body: '', score: 0,
        factsHash: null, materialKey: draft.materialKey, closedMaterialKey: closedIds, closedBy: 'owner', closedReason: 'not_relevant',
        resolvedAt: old.closedAt, updatedAt: old.closedAt, snoozedUntil: null, expiresAt: null, clearStreak: 0, episode: 1, notifiedAt: null,
      }
      actions.push(
        ownerClosedReopens(asClosed, draft, cfg, now)
          ? { type: 'insert', draft, closedMaterialKey: closedIds }
          : { type: 'insert', draft, closed: { resolvedAt: old.closedAt }, closedMaterialKey: closedIds },
      )
      continue
    }
    if (row.status === 'open') {
      actions.push({ type: 'refresh', row, draft })
    } else if (row.status === 'snoozed') {
      const due = row.snoozedUntil != null && row.snoozedUntil <= now.toISOString()
      actions.push(due || snoozeWakesEarly(row, draft, cfg) ? { type: 'wake', row, draft } : { type: 'snooze_refresh', row, draft })
    } else if (isOwnerClosed(row)) {
      actions.push(ownerClosedReopens(row, draft, cfg, now) ? { type: 'reopen', row, draft, clearNotified: true } : { type: 'touch', row, draft })
    } else {
      // Retired, or closed by the system: the condition is back.
      const closedAt = new Date(row.resolvedAt ?? row.updatedAt).getTime()
      const longEnough = !Number.isFinite(closedAt) || now.getTime() - closedAt >= RENOTIFY_AFTER_RETIRED_MS
      actions.push({ type: 'reopen', row, draft, clearNotified: longEnough })
    }
  }

  const nowIso = now.toISOString()
  for (const row of rows) {
    if (fired.has(row.dedupeKey)) continue
    if (row.status !== 'open' && row.status !== 'snoozed') continue
    const cfg = kindConfig(row.kind)
    const status = kindStatus.get(row.kind)
    const clear = !!status && status.ok && !status.truncated

    if (row.status === 'snoozed') {
      // A snoozed card is only looked at when its time comes; an unknown detector leaves it for the next run.
      if (row.snoozedUntil != null && row.snoozedUntil <= nowIso && clear && cfg.retire === 'on_clear') {
        actions.push({ type: 'retire', row, reason: 'condition_cleared' })
      }
      continue
    }
    if (row.expiresAt != null && row.expiresAt <= nowIso) {
      actions.push({ type: 'retire', row, reason: 'expired' })
      continue
    }
    if (cfg.retire === 'ttl_only' || !clear) continue
    const streak = row.clearStreak + 1
    if (!cfg.hysteresis || streak >= CLEAR_RUNS_TO_RETIRE) actions.push({ type: 'retire', row, reason: 'condition_cleared' })
    else actions.push({ type: 'streak', row, clearStreak: streak })
  }
  return actions
}

/** Will this action leave an open card? Only those are worth sending to the model. */
export function leavesOpen(action: LifecycleAction): action is Extract<LifecycleAction, { draft: LifecycleDraft }> {
  if (action.type === 'insert') return !action.closed
  return action.type === 'refresh' || action.type === 'reopen' || action.type === 'wake'
}

export interface LifecycleCounts {
  created: number
  updated: number
  reopened: number
  retired: number
  woken: number
}

function toRow(r: typeof harnessInsights.$inferSelect): LifecycleRow {
  return {
    id: r.id,
    kind: r.kind,
    dedupeKey: r.dedupeKey,
    status: r.status,
    severity: r.severity,
    title: r.title,
    body: r.body,
    score: r.score,
    factsHash: r.factsHash ?? null,
    materialKey: parseIdList(r.materialKey) ?? [],
    closedMaterialKey: parseIdList(r.closedMaterialKey),
    closedBy: r.closedBy ?? null,
    closedReason: r.closedReason ?? null,
    resolvedAt: r.resolvedAt ?? null,
    updatedAt: r.updatedAt,
    snoozedUntil: r.snoozedUntil ?? null,
    expiresAt: r.expiresAt ?? null,
    clearStreak: r.clearStreak ?? 0,
    episode: r.episode ?? 1,
    notifiedAt: r.notifiedAt ?? null,
  }
}

/** Rows this run can affect: everything open or snoozed, plus whatever the drafts point at. */
export async function loadLifecycleRows(db: Db, dedupeKeys: string[]): Promise<LifecycleRow[]> {
  const open = await db.select().from(harnessInsights).where(inArray(harnessInsights.status, ['open', 'snoozed']))
  const out = new Map(open.map((r) => [r.id, toRow(r)]))
  for (let i = 0; i < dedupeKeys.length; i += 200) {
    const chunk = dedupeKeys.slice(i, i + 200)
    const rows = await db.select().from(harnessInsights).where(inArray(harnessInsights.dedupeKey, chunk))
    for (const r of rows) out.set(r.id, toRow(r))
  }
  return [...out.values()]
}

/**
 * Two kinds changed their key, and a new key must not forget what the owner already said:
 *   - `priority_neglected` used to embed the ISO week, so a dismissal lasted a week.
 *   - `stale_commitment` used to be one card per commitment and is now one per person. The new
 *     card inherits the commitments the owner closed one by one, so only a new one brings it back.
 */
export async function legacyClosedAtForDrafts(db: Db, drafts: LifecycleDraft[]): Promise<Map<string, LegacyClose>> {
  const out = new Map<string, LegacyClose>()
  const ownerClosed = (r: { status: string; closedBy: string | null }) => (r.status === 'dismissed' || r.status === 'acted') && r.closedBy !== 'system'

  const priorityKeys = [...new Set(drafts.filter((d) => d.kind === 'priority_neglected').map((d) => d.dedupeKey))]
  if (priorityKeys.length > 0) {
    const rows = await db
      .select({ dedupeKey: harnessInsights.dedupeKey, status: harnessInsights.status, closedBy: harnessInsights.closedBy, updatedAt: harnessInsights.updatedAt, resolvedAt: harnessInsights.resolvedAt })
      .from(harnessInsights)
      .where(or(...priorityKeys.map((k) => like(harnessInsights.dedupeKey, `${k}:%`))))
    for (const r of rows) {
      if (!ownerClosed(r)) continue
      const key = priorityKeys.find((k) => r.dedupeKey.startsWith(`${k}:`))
      if (!key) continue
      const at = r.resolvedAt ?? r.updatedAt
      const cur = out.get(key)
      if (!cur || cur.closedAt < at) out.set(key, { closedAt: at })
    }
  }

  const staleDrafts = drafts.filter((d) => d.kind === 'stale_commitment')
  if (staleDrafts.length > 0) {
    const rows = await db
      .select({ dedupeKey: harnessInsights.dedupeKey, status: harnessInsights.status, closedBy: harnessInsights.closedBy, updatedAt: harnessInsights.updatedAt, resolvedAt: harnessInsights.resolvedAt })
      .from(harnessInsights)
      .where(eq(harnessInsights.kind, 'stale_commitment'))
    // Old key: `stale_commitment:<commitmentId>`.
    const closedAtByCommitment = new Map<string, string>()
    for (const r of rows) {
      if (!ownerClosed(r)) continue
      closedAtByCommitment.set(`commitment:${r.dedupeKey.slice('stale_commitment:'.length)}`, r.resolvedAt ?? r.updatedAt)
    }
    for (const d of staleDrafts) {
      const closedIds = d.materialKey.filter((id) => closedAtByCommitment.has(id))
      if (closedIds.length === 0) continue
      const closedAt = closedIds.map((id) => closedAtByCommitment.get(id) as string).sort().pop() as string
      out.set(d.dedupeKey, { closedAt, closedIds })
    }
  }
  return out
}

/**
 * Write the plan. `text` carries the final wording for drafts that end up open.
 * `silent` is the migration run: everything it opens is marked as already notified.
 */
export async function applyLifecycle(
  db: Db,
  actions: LifecycleAction[],
  options: {
    now: Date
    text?: Map<string, { title: string; body: string }>
    silent?: boolean
    /** The owner's mode for a kind, when it differs from the registry default. */
    modeOf?: (kind: string) => 'live' | 'shadow'
  },
): Promise<LifecycleCounts> {
  const { now } = options
  const nowIso = now.toISOString()
  const counts: LifecycleCounts = { created: 0, updated: 0, reopened: 0, retired: 0, woken: 0 }

  const draftFields = (draft: LifecycleDraft) => {
    const cfg = kindConfig(draft.kind)
    const text = options.text?.get(draft.dedupeKey)
    return {
      kind: draft.kind,
      title: text?.title ?? draft.title,
      body: text?.body ?? draft.body,
      severity: draft.severity,
      score: draft.score,
      personId: draft.personId,
      sources: JSON.stringify(draft.sources),
      facts: JSON.stringify(draft.facts),
      factsHash: insightFactsHash(draft),
      tier: cfg.tier,
      mode: options.modeOf?.(draft.kind) ?? cfg.mode,
      generatedAt: nowIso,
      expiresAt: new Date(now.getTime() + draft.ttlDays * DAY_MS).toISOString(),
      lastFiredAt: nowIso,
      updatedAt: nowIso,
    }
  }
  const material = (draft: LifecycleDraft) => JSON.stringify([...draft.materialKey].sort())

  for (const action of actions) {
    switch (action.type) {
      case 'insert': {
        const closed = action.closed
        await db.insert(harnessInsights).values({
          ...draftFields(action.draft),
          id: `hi_${now.getTime()}_${Math.random().toString(36).slice(2, 8)}`,
          dedupeKey: action.draft.dedupeKey,
          materialKey: material(action.draft),
          status: closed ? 'dismissed' : 'open',
          episode: 1,
          clearStreak: 0,
          firstSeenAt: nowIso,
          createdAt: nowIso,
          ...(closed
            ? {
                closedBy: 'owner',
                closedReason: 'not_relevant',
                resolvedAt: closed.resolvedAt,
                closedMaterialKey: JSON.stringify([...(action.closedMaterialKey ?? action.draft.materialKey)].sort()),
              }
            : {
                notifiedAt: options.silent ? nowIso : null,
                ...(action.closedMaterialKey ? { closedMaterialKey: JSON.stringify([...action.closedMaterialKey].sort()) } : {}),
              }),
        })
        if (!closed) counts.created++
        break
      }
      case 'refresh':
        await db
          .update(harnessInsights)
          .set({ ...draftFields(action.draft), materialKey: material(action.draft), clearStreak: 0 })
          .where(eq(harnessInsights.id, action.row.id))
        counts.updated++
        break
      case 'reopen':
        await db
          .update(harnessInsights)
          .set({
            ...draftFields(action.draft),
            materialKey: material(action.draft),
            status: 'open',
            episode: action.row.episode + 1,
            clearStreak: 0,
            firstSeenAt: nowIso,
            firstShownAt: null,
            closedBy: null,
            closedReason: null,
            resolvedAt: null,
            snoozedUntil: null,
            pushAttempts: 0,
            ...(options.silent ? { notifiedAt: nowIso } : action.clearNotified ? { notifiedAt: null } : {}),
          })
          .where(eq(harnessInsights.id, action.row.id))
        counts.reopened++
        break
      case 'touch':
        // Still closed. Record that it fired and what it is about now; leave the card as the owner left it.
        await db
          .update(harnessInsights)
          .set({ lastFiredAt: nowIso, materialKey: material(action.draft) })
          .where(eq(harnessInsights.id, action.row.id))
        break
      case 'snooze_refresh': {
        // Facts stay current while the card sleeps; `materialKey` is kept as it was when the owner snoozed.
        await db.update(harnessInsights).set(draftFields(action.draft)).where(eq(harnessInsights.id, action.row.id))
        break
      }
      case 'wake':
        await db
          .update(harnessInsights)
          .set({ ...draftFields(action.draft), materialKey: material(action.draft), status: 'open', snoozedUntil: null, clearStreak: 0 })
          .where(eq(harnessInsights.id, action.row.id))
        counts.woken++
        break
      case 'streak':
        await db.update(harnessInsights).set({ clearStreak: action.clearStreak }).where(eq(harnessInsights.id, action.row.id))
        break
      case 'retire':
        await db
          .update(harnessInsights)
          .set({
            status: 'retired',
            closedBy: 'system',
            closedReason: action.reason,
            resolvedAt: nowIso,
            snoozedUntil: null,
            clearStreak: 0,
            updatedAt: nowIso,
          })
          .where(eq(harnessInsights.id, action.row.id))
        counts.retired++
        break
    }
  }
  return counts
}

// ─── One-time migration of rows written before the lifecycle existed ───────

/**
 * Bumped whenever a release changes card keys or rules in a way that makes the first run after
 * it open cards for things that are not news (v2: `stale_commitment` became one card per person).
 * That first run is silent: what it opens is marked as already notified.
 */
export const LIFECYCLE_VERSION = 2
const versionStamp = (iso: string) => `v${LIFECYCLE_VERSION}:${iso}`

export async function lifecycleMigrationPending(db: Db): Promise<boolean> {
  const [row] = await db
    .select({ at: userSettings.harnessLifecycleMigratedAt })
    .from(userSettings)
    .where(eq(userSettings.id, SETTINGS_ID))
    .limit(1)
  return !row?.at || !row.at.startsWith(`v${LIFECYCLE_VERSION}:`)
}

export async function markLifecycleMigrated(db: Db, now: Date): Promise<void> {
  const nowIso = now.toISOString()
  const stamp = versionStamp(nowIso)
  const [row] = await db.select({ id: userSettings.id }).from(userSettings).where(eq(userSettings.id, SETTINGS_ID)).limit(1)
  if (row) await db.update(userSettings).set({ harnessLifecycleMigratedAt: stamp }).where(eq(userSettings.id, SETTINGS_ID))
  else await db.insert(userSettings).values({ id: SETTINGS_ID, harnessLifecycleMigratedAt: stamp, updatedAt: nowIso })
}

/**
 * Give old rows the fields the lifecycle reads. Rows the owner closed keep what they closed:
 * the ids in `sources`. For the constant-key kinds `sources` held only the first three items,
 * so the closed set is left unknown and the card may return once its cooldown has passed.
 */
export async function seedLifecycleFields(db: Db): Promise<number> {
  const rows = await db.select().from(harnessInsights)
  let seeded = 0
  for (const r of rows) {
    if (r.firstSeenAt) continue
    let sources: { nodeId: string }[] = []
    try {
      const parsed = JSON.parse(r.sources ?? '[]')
      if (Array.isArray(parsed)) sources = parsed
    } catch {
      /* unreadable sources: leave the material empty */
    }
    const materialKey = JSON.stringify(defaultMaterialKey(sources))
    const ownerClosed = r.status === 'acted' || r.status === 'dismissed'
    const cfg = kindConfig(r.kind)
    await db
      .update(harnessInsights)
      .set({
        firstSeenAt: r.createdAt,
        lastFiredAt: r.generatedAt,
        materialKey,
        tier: cfg.tier,
        mode: cfg.mode,
        ...(ownerClosed
          ? {
              closedBy: 'owner',
              closedReason: r.status === 'acted' ? 'acted' : 'not_relevant',
              resolvedAt: r.updatedAt,
              closedMaterialKey: CONSTANT_KEY_KINDS.has(r.kind) ? null : materialKey,
            }
          : r.status === 'retired'
            ? { closedBy: 'system', closedReason: 'condition_cleared', resolvedAt: r.updatedAt }
            : {}),
      })
      .where(eq(harnessInsights.id, r.id))
    seeded++
  }
  return seeded
}

// ─── Pruning what the owner closed but no longer exists ────────────────────

/**
 * `closedMaterialKey` remembers every item the owner closed on a card. Items that were since
 * deleted would inflate it for ever, and the `threshold` rule ("half as many new items as were
 * closed") would be measured against things that are gone.
 */
export async function pruneClosedMaterial(db: Db): Promise<number> {
  const rows = await db
    .select({ id: harnessInsights.id, closedMaterialKey: harnessInsights.closedMaterialKey })
    .from(harnessInsights)
    .where(isNotNull(harnessInsights.closedMaterialKey))
  const wanted = new Map<string, Set<string>>()
  for (const r of rows) {
    for (const id of parseIdList(r.closedMaterialKey) ?? []) {
      const cut = id.indexOf(':')
      const prefix = id.slice(0, cut)
      if (cut > 0 && prefix in EXISTENCE) wanted.set(prefix, (wanted.get(prefix) ?? new Set()).add(id.slice(cut + 1)))
    }
  }
  const alive = new Set<string>()
  for (const [prefix, ids] of wanted) {
    const table = EXISTENCE[prefix as keyof typeof EXISTENCE]
    const list = [...ids]
    for (let i = 0; i < list.length; i += 200) {
      const found = await db.select({ id: table.id }).from(table).where(inArray(table.id, list.slice(i, i + 200)))
      for (const f of found) alive.add(`${prefix}:${f.id}`)
    }
  }
  let pruned = 0
  for (const r of rows) {
    const ids = parseIdList(r.closedMaterialKey) ?? []
    const kept = ids.filter((id) => !(id.slice(0, id.indexOf(':')) in EXISTENCE) || alive.has(id))
    if (kept.length === ids.length) continue
    pruned += ids.length - kept.length
    await db.update(harnessInsights).set({ closedMaterialKey: JSON.stringify(kept) }).where(eq(harnessInsights.id, r.id))
  }
  return pruned
}
