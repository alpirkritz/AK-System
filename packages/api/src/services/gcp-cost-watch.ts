/**
 * GCP cost watch — daily digest + anomaly flag built from the Notion
 * "GCP Daily Cost Tracking" database. See docs/specs/gcp-cost-watch.md.
 *
 * Deterministic (no LLM): detection is arithmetic over the daily rows and the
 * message is a fixed template. Stateless: every run re-reads Notion directly (no
 * table of our own); "ongoing since X" is recomputed from the rows, and the
 * once-a-day guard reuses the existing notification-preferences `lastSentAt`.
 * All I/O is injected (`GcpCostWatchDeps`) so the flow is unit-testable.
 */

import { findNotionAccountToken } from './notion-tasks-sync'

export const GCP_COST_NOTIFICATION_TYPE_ID = 'gcp_cost_watch'
export const GCP_COST_DEFAULT_DATABASE_ID = '42a1f239094381bc8c56deb2084f00de'
export const GCP_COST_DEFAULT_ACCOUNT_LABEL = 'DAZ'
/** WhatsApp group that receives the daily digest (must be in the bridge's WHATSAPP_ALLOWED_GROUP_JIDS). */
export const GCP_COST_DEFAULT_GROUP_JID = '120363430098695351@g.us'
const NOTION_VERSION = '2022-06-28'
const HISTORY_DAYS = 45
const MAX_PAGES = 3000

/** Tunable thresholds (spec: "Detectors"). Money values are in the DB currency. */
export const GCP_COST_WATCH_CONFIG = {
  /** Spike: yesterday ≥ ratio × median(prev 14 days) AND ≥ minTotalDelta above it. */
  spikeRatio: 1.5,
  spikeMinTotalDelta: 50,
  spikeMinServiceDelta: 20,
  spikeWindowDays: 14,
  spikeMinHistoryDays: 7,
  /** Level shift: mean(last 7 days) ≥ ratio × mean(previous 28 days). */
  levelShiftRatio: 1.5,
  levelRecentDays: 7,
  levelPriorDays: 28,
  levelMinWindowDays: 5,
  levelMinTotalDays: 12,
  /** New service / project: no cost in the previous window, yesterday ≥ minCost. */
  newMinCost: 5,
  newWindowDays: 14,
  /** Net guard: max(net[yesterday], net[day before]) ≥ this. */
  netGuard: 30,
  maxReasonLines: 2,
  topServices: 3,
} as const

export type GcpCostConfig = { -readonly [K in keyof typeof GCP_COST_WATCH_CONFIG]: number }

export type CostFlag = 'missing_data' | 'spike_total' | 'spike_service' | 'level_shift' | 'new_service' | 'new_project' | 'net_guard'

export interface CostRow {
  /** YYYY-MM-DD */
  date: string
  project: string
  service: string
  gross: number
  net: number
  currency: string
  /** ISO-ish timestamp of the last Notion sync of this row, when known. */
  lastSynced: string | null
}

export interface PreviousState {
  date: string
  flags: CostFlag[]
  sinceDate: string | null
}

export interface CostEvaluation {
  day: string
  gross: number
  net: number
  currency: string
  mtdGross: number
  mtdNet: number
  topServices: Array<{ service: string; gross: number }>
  flags: CostFlag[]
  /** Red-flag reason lines (already formatted, max `maxReasonLines`). */
  reasons: string[]
  /** Start of the current ongoing anomaly (YYYY-MM-DD) or null. */
  sinceDate: string | null
  preliminary: boolean
  /** Fewer days of history than the detectors need. */
  insufficientHistory: boolean
  missingDay: boolean
}

// ─── Small helpers ───────────────────────────────────────────────────────────

export function addDays(iso: string, delta: number): string {
  const d = new Date(`${iso}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + delta)
  return d.toISOString().slice(0, 10)
}

function median(values: number[]): number {
  if (values.length === 0) return 0
  const s = [...values].sort((a, b) => a - b)
  const mid = Math.floor(s.length / 2)
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2
}

function mean(values: number[]): number {
  return values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0
}

/** Whole number with thousands separators: 3272 → "3,272". */
const round = (n: number): string => Math.round(n).toLocaleString('en-US')

/** "₪1,234.50" / "-₪0.00" / "12" → number. Empty/garbage → 0. */
export function parseMoney(raw: unknown): number {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : 0
  if (typeof raw !== 'string') return 0
  const cleaned = raw.replace(/[^0-9.\-]/g, '')
  const n = Number.parseFloat(cleaned)
  return Number.isFinite(n) ? n : 0
}

function currencySymbol(code: string): string {
  return code === 'ILS' || code === '' ? '₪' : `${code} `
}

/** 2026-12-08 → "8.12" */
function shortDate(iso: string): string {
  const [, m, d] = iso.split('-')
  return `${Number(d)}.${Number(m)}`
}

function groupByDay<T>(items: T[], dayOf: (t: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>()
  for (const it of items) {
    const k = dayOf(it)
    const arr = out.get(k)
    if (arr) arr.push(it)
    else out.set(k, [it])
  }
  return out
}

/** Collapses duplicate rows of the same (date, project, service): the latest-synced wins. */
export function dedupeRows(rows: CostRow[]): CostRow[] {
  const byKey = new Map<string, CostRow>()
  for (const r of rows) {
    const key = `${r.date}|${r.project}|${r.service}`
    const prev = byKey.get(key)
    if (!prev || (r.lastSynced ?? '') >= (prev.lastSynced ?? '')) byKey.set(key, r)
  }
  return [...byKey.values()]
}

// ─── Evaluation ──────────────────────────────────────────────────────────────

/**
 * Evaluates `day` (yesterday, never today) against the history in `rows`.
 * `previous` is the verdict stored for the day before (continuity wording).
 */
export function evaluateCosts(
  rowsIn: CostRow[],
  opts: { day: string; previous?: PreviousState | null; config?: Partial<GcpCostConfig> },
): CostEvaluation {
  const cfg: GcpCostConfig = { ...GCP_COST_WATCH_CONFIG, ...(opts.config ?? {}) }
  const rows = dedupeRows(rowsIn)
  const { day } = opts
  const currency = rows.find((r) => r.currency)?.currency ?? 'ILS'
  const sym = currencySymbol(currency)

  const byDay = groupByDay(rows, (r) => r.date)
  const grossOn = (d: string): number => (byDay.get(d) ?? []).reduce((a, r) => a + r.gross, 0)
  const netOn = (d: string): number => (byDay.get(d) ?? []).reduce((a, r) => a + r.net, 0)
  const hasData = (d: string): boolean => (byDay.get(d) ?? []).length > 0

  const dayRows = byDay.get(day) ?? []
  const gross = grossOn(day)
  const net = netOn(day)

  const month = day.slice(0, 7)
  const mtdRows = rows.filter((r) => r.date.startsWith(month) && r.date <= day)
  const mtdGross = mtdRows.reduce((a, r) => a + r.gross, 0)
  const mtdNet = mtdRows.reduce((a, r) => a + r.net, 0)

  const serviceTotals = new Map<string, number>()
  for (const r of dayRows) serviceTotals.set(r.service, (serviceTotals.get(r.service) ?? 0) + r.gross)
  const topServices = [...serviceTotals.entries()]
    .map(([service, g]) => ({ service, gross: g }))
    .sort((a, b) => b.gross - a.gross)
    .slice(0, cfg.topServices)

  const base: CostEvaluation = {
    day,
    gross,
    net,
    currency,
    mtdGross,
    mtdNet,
    topServices,
    flags: [],
    reasons: [],
    sinceDate: null,
    preliminary: isPreliminary(dayRows, day),
    insufficientHistory: false,
    missingDay: false,
  }

  if (dayRows.length === 0) {
    return { ...base, flags: ['missing_data'], reasons: ['אין נתונים לאתמול — הסנכרון ל-Notion לא רץ?'], missingDay: true }
  }

  // ── history windows (calendar days that actually have rows) ──
  const prevDays: string[] = []
  for (let i = 1; i <= cfg.spikeWindowDays; i++) {
    const d = addDays(day, -i)
    if (hasData(d)) prevDays.push(d)
  }
  const enoughForSpike = prevDays.length >= cfg.spikeMinHistoryDays
  base.insufficientHistory = !enoughForSpike

  const flags: CostFlag[] = []
  const candidates: Array<{ flag: CostFlag; line: string; priority: number }> = []

  // ── 3. new service / project ──
  if (enoughForSpike) {
    const seenServices = new Set<string>()
    const seenProjects = new Set<string>()
    for (let i = 1; i <= cfg.newWindowDays; i++) {
      for (const r of byDay.get(addDays(day, -i)) ?? []) {
        if (r.gross > 0) {
          seenServices.add(r.service)
          seenProjects.add(r.project)
        }
      }
    }
    const projectTotals = new Map<string, number>()
    for (const r of dayRows) projectTotals.set(r.project, (projectTotals.get(r.project) ?? 0) + r.gross)
    const newServices = [...serviceTotals.entries()]
      .filter(([s, g]) => g >= cfg.newMinCost && !seenServices.has(s))
      .sort((a, b) => b[1] - a[1])
    const newProjects = [...projectTotals.entries()]
      .filter(([p, g]) => g >= cfg.newMinCost && !seenProjects.has(p))
      .sort((a, b) => b[1] - a[1])
    if (newServices.length) {
      flags.push('new_service')
      const shown = newServices.slice(0, 2).map(([s, g]) => `${s} ${sym}${round(g)}`).join(', ')
      const more = newServices.length > 2 ? ` ועוד ${newServices.length - 2}` : ''
      candidates.push({ flag: 'new_service', line: `שירות חדש: ${shown}${more}`, priority: 1 })
    }
    if (newProjects.length) {
      flags.push('new_project')
      const shown = newProjects.slice(0, 2).map(([p, g]) => `${p} ${sym}${round(g)}`).join(', ')
      candidates.push({ flag: 'new_project', line: `פרויקט חדש: ${shown}`, priority: 1 })
    }

    // ── 1. spike: total + per service ──
    const prevTotals = prevDays.map(grossOn)
    const med = median(prevTotals)
    const totalSpike = med > 0 && gross >= cfg.spikeRatio * med && gross - med >= cfg.spikeMinTotalDelta

    const serviceDeltas: Array<{ service: string; gross: number; med: number; delta: number }> = []
    const allServices = new Set<string>(serviceTotals.keys())
    for (const s of allServices) {
      const series = prevDays.map((d) => (byDay.get(d) ?? []).filter((r) => r.service === s).reduce((a, r) => a + r.gross, 0))
      const sMed = median(series)
      const g = serviceTotals.get(s) ?? 0
      serviceDeltas.push({ service: s, gross: g, med: sMed, delta: g - sMed })
    }
    const serviceSpikes = serviceDeltas
      .filter((s) => s.med > 0 && s.gross >= cfg.spikeRatio * s.med && s.delta >= cfg.spikeMinServiceDelta)
      .sort((a, b) => b.delta - a.delta)

    const ongoing =
      !!opts.previous &&
      opts.previous.flags.length > 0 &&
      opts.previous.date === addDays(day, -1) &&
      !opts.previous.flags.includes('missing_data')
    const since = ongoing ? (opts.previous?.sinceDate ?? opts.previous?.date ?? day) : day

    if (totalSpike) {
      flags.push('spike_total')
      const leaders = serviceDeltas
        .filter((s) => s.delta > 0)
        .sort((a, b) => b.delta - a.delta)
        .slice(0, 2)
        .map((s) => s.service)
      const times = (gross / med).toFixed(1)
      const lead = leaders.length ? ` ${leaders.join(' ו-')} מובילים את העלייה.` : ''
      const since_ = ongoing && since !== day ? `נמשכת מאז ${shortDate(since)} · ` : ''
      candidates.push({
        flag: 'spike_total',
        line: `${since_}העלות היומית גבוהה פי ${times} מהרגיל (חציון ${sym}${round(med)}).${lead}`,
        priority: 2,
      })
    }
    if (serviceSpikes.length && !totalSpike) {
      flags.push('spike_service')
      const s = serviceSpikes[0]
      candidates.push({
        flag: 'spike_service',
        line: `קפיצה ב-${s.service}: ${sym}${round(s.gross)} — פי ${(s.gross / s.med).toFixed(1)} מהרגיל`,
        priority: 2,
      })
    } else if (serviceSpikes.length) {
      flags.push('spike_service')
    }

    // ── 2. level shift ──
    const recent: string[] = []
    for (let i = 0; i < cfg.levelRecentDays; i++) {
      const d = addDays(day, -i)
      if (hasData(d)) recent.push(d)
    }
    const prior: string[] = []
    for (let i = cfg.levelRecentDays; i < cfg.levelRecentDays + cfg.levelPriorDays; i++) {
      const d = addDays(day, -i)
      if (hasData(d)) prior.push(d)
    }
    if (
      recent.length >= cfg.levelMinWindowDays &&
      prior.length >= cfg.levelMinWindowDays &&
      recent.length + prior.length >= cfg.levelMinTotalDays
    ) {
      const priorMean = mean(prior.map(grossOn))
      const recentMean = mean(recent.map(grossOn))
      if (priorMean > 0 && recentMean >= cfg.levelShiftRatio * priorMean) {
        flags.push('level_shift')
        // Start of the trailing run of days at/above the shifted level.
        const threshold = cfg.levelShiftRatio * priorMean
        let start = day
        for (let i = 1; i < cfg.levelRecentDays + cfg.levelPriorDays; i++) {
          const d = addDays(day, -i)
          if (!hasData(d)) continue
          if (grossOn(d) >= threshold) start = d
          else break
        }
        candidates.push({
          flag: 'level_shift',
          line: `הרמה עלתה פי ${(recentMean / priorMean).toFixed(1)} מאז ${shortDate(start)} ונמשכת`,
          priority: 3,
        })
        base.sinceDate = start
      }
    }

    base.sinceDate = flags.length ? (base.sinceDate ?? since) : null
  }

  // ── 4. net guard (works without history) ──
  const netPeak = Math.max(net, netOn(addDays(day, -1)))
  if (netPeak >= cfg.netGuard) {
    flags.push('net_guard')
    candidates.push({
      flag: 'net_guard',
      line: `תשלום אמיתי ${sym}${round(netPeak)} — הקרדיט אולי לא מכסה`,
      priority: 4,
    })
    if (!base.sinceDate) {
      const ongoing = !!opts.previous && opts.previous.date === addDays(day, -1) && opts.previous.flags.length > 0
      base.sinceDate = ongoing ? (opts.previous?.sinceDate ?? opts.previous?.date ?? day) : day
    }
  }

  candidates.sort((a, b) => a.priority - b.priority)
  return {
    ...base,
    flags,
    reasons: candidates.slice(0, cfg.maxReasonLines).map((c) => c.line),
  }
}

/** True when some of the day's rows were synced less than ~24h after the day ended. */
function isPreliminary(dayRows: CostRow[], day: string): boolean {
  const dayEnd = Date.parse(`${addDays(day, 1)}T00:00:00Z`)
  return dayRows.some((r) => {
    if (!r.lastSynced) return false
    const t = Date.parse(r.lastSynced)
    return Number.isFinite(t) && t - dayEnd < 24 * 3600 * 1000
  })
}

// ─── Message ─────────────────────────────────────────────────────────────────

/**
 * WhatsApp-formatted digest: *bold* headings, one fact per line, emoji as visual anchors.
 * "שימוש כולל" = gross usage; "מכוסה בקרדיט" = covered by credits; "תשלום אמיתי" = net, what is actually paid.
 */
export function formatMessage(ev: CostEvaluation): string {
  const sym = currencySymbol(ev.currency)
  const out: string[] = [`☁️ *עלויות GCP — אתמול (${shortDate(ev.day)})*`, '']

  if (ev.missingDay) {
    out.push(`🔴 *${ev.reasons[0]}*`)
    return out.join('\n')
  }

  if (ev.reasons.length) {
    out.push('🔴 *חריגה בעלות*')
    for (const r of ev.reasons) out.push(`• ${r}`)
    out.push('')
  }

  const covered = Math.max(0, ev.gross - ev.net)
  out.push(`💰 *${sym}${round(ev.gross)}* שימוש כולל`)
  out.push(`🎁 ${sym}${round(covered)} מכוסה בקרדיט`)
  out.push(`💳 *${sym}${round(ev.net)}* תשלום אמיתי`)

  if (ev.topServices.length) {
    out.push('', '📊 *הכי יקרים*')
    for (const s of ev.topServices) out.push(`• ${s.service} — ${sym}${round(s.gross)}`)
  }

  out.push('', '📅 *מתחילת החודש*', `${sym}${round(ev.mtdGross)} שימוש כולל · ${sym}${round(ev.mtdNet)} תשלום אמיתי`)

  if (ev.insufficientHistory) out.push('', '_אין עדיין מספיק היסטוריה לזיהוי חריגות_')
  if (ev.preliminary) out.push('', '_נתון ראשוני, עשוי להתעדכן_')
  return out.join('\n')
}

// ─── Notion row parsing ──────────────────────────────────────────────────────

type NotionProp = Record<string, unknown> & { type: string }

export interface NotionCostPage {
  id: string
  properties: Record<string, NotionProp>
}

function plain(arr: unknown): string {
  return Array.isArray(arr) ? arr.map((r) => (r as { plain_text?: string }).plain_text ?? '').join('') : ''
}

function propText(prop: NotionProp | undefined): string {
  if (!prop) return ''
  switch (prop.type) {
    case 'title': return plain(prop.title)
    case 'rich_text': return plain(prop.rich_text)
    case 'select': return ((prop.select as { name?: string } | null)?.name) ?? ''
    case 'status': return ((prop.status as { name?: string } | null)?.name) ?? ''
    case 'formula': {
      const f = prop.formula as { string?: string | null; number?: number | null } | null
      return f?.string ?? (f?.number != null ? String(f.number) : '')
    }
    case 'date': return ((prop.date as { start?: string } | null)?.start) ?? ''
    default: return ''
  }
}

function propNumber(prop: NotionProp | undefined): number {
  if (!prop) return 0
  switch (prop.type) {
    case 'number': return parseMoney(prop.number)
    case 'formula': {
      const f = prop.formula as { number?: number | null; string?: string | null } | null
      return f?.number != null ? parseMoney(f.number) : parseMoney(f?.string)
    }
    case 'rollup': return parseMoney((prop.rollup as { number?: number | null } | null)?.number)
    case 'title':
    case 'rich_text':
    case 'select': return parseMoney(propText(prop))
    default: return 0
  }
}

/** Notion pages → rows. Pages without a usable date are skipped. Columns are read by name. */
export function rowsFromPages(pages: NotionCostPage[]): CostRow[] {
  const out: CostRow[] = []
  for (const p of pages) {
    const props = p.properties ?? {}
    const key = propText(props.Key)
    const keyParts = key.split('|')
    const dateRaw = propText(props.Date) || keyParts[0] || ''
    const date = /^\d{4}-\d{2}-\d{2}/.test(dateRaw) ? dateRaw.slice(0, 10) : ''
    if (!date) continue
    const project = propText(props.Project) || keyParts[1] || ''
    const service = propText(props.Service) || keyParts[2] || ''
    if (!service) continue
    out.push({
      date,
      project,
      service,
      gross: propNumber(props.Cost),
      net: propNumber(props['Net Cost']),
      currency: propText(props.Currency) || 'ILS',
      lastSynced: propText(props['Last Synced']) || null,
    })
  }
  return out
}

// ─── Run flow ────────────────────────────────────────────────────────────────

/**
 * Evaluates `day` and, recursively, the days before it (max `depth`) so the
 * "ongoing since" wording is derived from the rows alone — no stored state.
 */
export function evaluateWithContinuity(rows: CostRow[], day: string, depth = 14): CostEvaluation {
  let previous: PreviousState | null = null
  if (depth > 0) {
    const prevDay = addDays(day, -1)
    if (rows.some((r) => r.date === prevDay)) {
      const prev = evaluateWithContinuity(rows, prevDay, depth - 1)
      if (prev.flags.length > 0) previous = { date: prevDay, flags: prev.flags, sinceDate: prev.sinceDate }
    }
  }
  return evaluateCosts(rows, { day, previous })
}

export interface GcpCostWatchDeps {
  /** Rows of the last ~45 days, read straight from Notion (any order, duplicates allowed). */
  listRows: (sinceDate: string) => Promise<CostRow[]>
  /** Delivers the one daily message (push/WhatsApp per the notification preferences). */
  notify: (text: string, ev: CostEvaluation) => Promise<void>
  /** Once-a-day guard: true when today's digest was already sent. */
  wasSentToday: () => Promise<boolean>
  markSent: () => Promise<void>
  /** Today in the user's timezone, YYYY-MM-DD. */
  today: () => string
}

export interface GcpCostWatchResult {
  ok: boolean
  skipped?: 'already-sent'
  evaluation?: CostEvaluation
  message?: string
  dryRun?: boolean
  error?: string
}

export async function runGcpCostWatch(deps: GcpCostWatchDeps, opts?: { dryRun?: boolean; force?: boolean }): Promise<GcpCostWatchResult> {
  try {
    if (!opts?.force && !opts?.dryRun && (await deps.wasSentToday())) return { ok: true, skipped: 'already-sent' }

    const day = addDays(deps.today(), -1)
    const rows = await deps.listRows(addDays(day, -HISTORY_DAYS))
    const evaluation = evaluateWithContinuity(rows, day)
    const message = formatMessage(evaluation)

    if (opts?.dryRun) return { ok: true, evaluation, message, dryRun: true }

    await deps.notify(message, evaluation)
    await deps.markSent()
    return { ok: true, evaluation, message }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'gcp-cost-watch failed' }
  }
}

// ─── Notion I/O ──────────────────────────────────────────────────────────────

async function notionFetch(token: string, url: string, init?: RequestInit): Promise<Record<string, unknown>> {
  const res = await fetch(url, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, 'Notion-Version': NOTION_VERSION, 'Content-Type': 'application/json' },
  })
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>
  if (!res.ok) throw new Error(`Notion ${res.status}: ${(json.message as string) || (json.code as string) || 'request failed'}`)
  return json
}

export function resolveGcpCostGroupJid(): string {
  return process.env.GCP_COST_WHATSAPP_GROUP_JID?.trim() || GCP_COST_DEFAULT_GROUP_JID
}

export function resolveGcpCostDatabaseId(): string {
  return (process.env.GCP_COST_NOTION_DB_ID?.trim() || GCP_COST_DEFAULT_DATABASE_ID).replace(/-/g, '')
}

/** Real list function: Notion REST, rows from `sinceDate` on, paginated. */
export function createLiveGcpCostListRows(): GcpCostWatchDeps['listRows'] {
  const label = process.env.GCP_COST_NOTION_ACCOUNT?.trim() || GCP_COST_DEFAULT_ACCOUNT_LABEL
  const databaseId = resolveGcpCostDatabaseId()
  return async (sinceDate) => {
    const token = findNotionAccountToken(label)
    if (!token) throw new Error(`חשבון Notion "${label}" לא מוגדר (NOTION_ACCOUNTS)`)
    const pages: NotionCostPage[] = []
    let cursor: string | undefined
    do {
      const body: Record<string, unknown> = {
        page_size: 100,
        filter: { property: 'Date', date: { on_or_after: sinceDate } },
      }
      if (cursor) body.start_cursor = cursor
      const json = await notionFetch(token, `https://api.notion.com/v1/databases/${databaseId}/query`, {
        method: 'POST',
        body: JSON.stringify(body),
      })
      for (const r of (json.results as Array<Record<string, unknown>>) ?? []) {
        pages.push({ id: r.id as string, properties: r.properties as Record<string, NotionProp> })
      }
      cursor = json.has_more && pages.length < MAX_PAGES ? (json.next_cursor as string) : undefined
    } while (cursor)
    return rowsFromPages(pages)
  }
}
