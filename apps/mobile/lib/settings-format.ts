/** Pure helpers for the settings / agent-config screens. */

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/

export function isHhmm(value: string): boolean {
  return HHMM.test(value.trim())
}

/**
 * `7:5`, `0730`, `07.30` → `07:30`; null when it is not a time of day. People type times on a
 * phone keyboard without the leading zero or the colon.
 */
export function normalizeTime(raw: string): string | null {
  const value = raw.trim()
  if (!value) return null
  let h: number
  let m: number
  const sep = /^(\d{1,2})[:.](\d{1,2})$/.exec(value)
  if (sep) {
    h = Number(sep[1])
    m = Number(sep[2])
  } else if (/^\d{3,4}$/.test(value)) {
    h = Number(value.slice(0, value.length - 2))
    m = Number(value.slice(-2))
  } else if (/^\d{1,2}$/.test(value)) {
    h = Number(value)
    m = 0
  } else {
    return null
  }
  if (h > 23 || m > 59) return null
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
}

/**
 * A free-text list of times ("07:00, 13:30 19") → sorted unique `HH:MM`s plus whatever could
 * not be read, so the screen can say what it dropped instead of silently saving less.
 */
export function parseScheduleTimes(raw: string): { times: string[]; invalid: string[] } {
  const times = new Set<string>()
  const invalid: string[] = []
  for (const part of raw.split(/[,;\s]+/)) {
    if (!part) continue
    const time = normalizeTime(part)
    if (time) times.add(time)
    else invalid.push(part)
  }
  return { times: [...times].sort(), invalid }
}

export function sortTimes(times: readonly string[]): string[] {
  return [...new Set(times)].sort()
}

/** Day offsets for exactly the given times (0 = today, 1 = tomorrow); stale keys are dropped. */
export function offsetsForTimes(
  times: readonly string[],
  offsets: Readonly<Record<string, 0 | 1 | undefined>>,
): Record<string, 0 | 1> {
  const out: Record<string, 0 | 1> = {}
  for (const t of times) out[t] = offsets[t] === 1 ? 1 : 0
  return out
}

export function sameOffsets(
  times: readonly string[],
  a: Readonly<Record<string, 0 | 1 | undefined>>,
  b: Readonly<Record<string, 0 | 1 | undefined>>,
): boolean {
  return times.every((t) => (a[t] === 1 ? 1 : 0) === (b[t] === 1 ? 1 : 0))
}

/** Harness "daily max" input: an integer 0–20, or null when the text is not one. */
export function parseDailyMax(raw: string): number | null {
  if (!/^\d{1,2}$/.test(raw.trim())) return null
  const n = Number(raw.trim())
  return n >= 0 && n <= 20 ? n : null
}

export const WORKSPACE_KIND_OPTIONS = [
  { value: 'employer', label: 'מעסיק' },
  { value: 'own_company', label: 'חברה / סטארטאפ שלי' },
  { value: 'personal', label: 'אישי' },
  { value: 'other', label: 'אחר' },
] as const

export type WorkspaceKind = (typeof WORKSPACE_KIND_OPTIONS)[number]['value']

export function workspaceKindLabel(kind: string | null | undefined): string | null {
  return WORKSPACE_KIND_OPTIONS.find((o) => o.value === kind)?.label ?? null
}

/** Web WorkspaceModal palette. */
export const WORKSPACE_COLORS = ['#2dd4bf', '#fb7185', '#38bdf8', '#b847e8', '#47e8a8']
/** Web settings page meeting-type palette. */
export const MEETING_TYPE_COLORS = ['#8b5cf6', '#2dd4bf', '#fb7185', '#38bdf8', '#e8c547', '#47e8a8']

type WorkspaceNode = { id: string; name: string; parentId?: string | null }

/**
 * Worlds (no parent) each followed by their workspaces, both by name. A child whose world is
 * missing from the list is shown at the top level rather than dropped.
 */
export function groupWorlds<T extends WorkspaceNode>(rows: readonly T[]): { world: T; children: T[] }[] {
  const ids = new Set(rows.map((r) => r.id))
  const byName = (a: T, b: T) => a.name.localeCompare(b.name, 'he')
  const top = rows.filter((r) => !r.parentId || !ids.has(r.parentId)).sort(byName)
  return top.map((world) => ({
    world,
    children: rows.filter((r) => r.parentId === world.id && r.id !== world.id).sort(byName),
  }))
}

/**
 * Worlds this row may be placed under: top-level rows other than itself. A world that already
 * has workspaces of its own cannot be nested (one level only), so it gets no options at all.
 */
export function parentOptions<T extends WorkspaceNode>(rows: readonly T[], selfId: string): T[] {
  if (rows.some((r) => r.parentId === selfId)) return []
  return rows.filter((r) => !r.parentId && r.id !== selfId)
}
