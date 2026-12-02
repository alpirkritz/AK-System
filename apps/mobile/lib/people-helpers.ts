/**
 * Pure helpers for the people and projects screens. No React Native imports,
 * so the web Vitest runner can execute the sibling test file.
 */

/** Same swatches as the web PersonModal / ProjectModal. */
export const PERSON_COLORS = ['#2dd4bf', '#fb7185', '#38bdf8', '#47e8a8', '#b847e8'] as const
export const PROJECT_COLORS = ['#38bdf8', '#2dd4bf', '#fb7185', '#47e8a8', '#b847e8'] as const
export const DEFAULT_PERSON_COLOR = '#2dd4bf'
export const DEFAULT_PROJECT_COLOR = '#38bdf8'

/** Web fallback when no person has a goal yet. */
export const GOAL_OPTIONS = ['Bi-Weekly', 'Monthly', 'Bi-Monthly', 'Quarterly'] as const

export type PersonForm = {
  name: string
  role: string
  email: string
  color: string
  phone: string
  company: string
  /** Billing company link. Not editable on mobile, but must survive a save. */
  companyId: string
  jobTitle: string
  linkedin: string
  tags: string
  expertIn: string
  lastContact: string
  goal: string
  contactFrequencyDays: string
  notes: string
}

export const EMPTY_PERSON_FORM: PersonForm = {
  name: '',
  role: '',
  email: '',
  color: DEFAULT_PERSON_COLOR,
  phone: '',
  company: '',
  companyId: '',
  jobTitle: '',
  linkedin: '',
  tags: '',
  expertIn: '',
  lastContact: '',
  goal: '',
  contactFrequencyDays: '',
  notes: '',
}

type PersonRowLike = {
  name?: string | null
  role?: string | null
  email?: string | null
  color?: string | null
  phone?: string | null
  company?: string | null
  companyId?: string | null
  jobTitle?: string | null
  linkedin?: string | null
  tags?: string | null
  expertIn?: string | null
  lastContact?: string | null
  goal?: string | null
  contactFrequencyDays?: number | null
  notes?: string | null
}

export function personToForm(person: PersonRowLike): PersonForm {
  return {
    name: person.name ?? '',
    role: person.role ?? '',
    email: person.email ?? '',
    color: person.color ?? DEFAULT_PERSON_COLOR,
    phone: person.phone ?? '',
    company: person.company ?? '',
    companyId: person.companyId ?? '',
    jobTitle: person.jobTitle ?? '',
    linkedin: person.linkedin ?? '',
    tags: person.tags ?? '',
    expertIn: person.expertIn ?? '',
    lastContact: person.lastContact ? person.lastContact.slice(0, 10) : '',
    goal: person.goal ?? '',
    contactFrequencyDays:
      person.contactFrequencyDays != null ? String(person.contactFrequencyDays) : '',
    notes: person.notes ?? '',
  }
}

/** What `people.create` / `people.update` accept: optional strings, never null (except companyId). */
export type PersonPayload = {
  name: string
  role?: string
  email?: string
  color?: string
  phone?: string
  company?: string
  companyId: string | null
  jobTitle?: string
  linkedin?: string
  tags?: string
  expertIn?: string
  lastContact?: string
  goal?: string
  contactFrequencyDays?: number
  notes?: string
}

const text = (value: string): string | undefined => {
  const trimmed = value.trim()
  return trimmed ? trimmed : undefined
}

/** A positive whole number of days, or undefined. The server rejects 0, negatives and fractions. */
export function parseCadenceDays(value: string): number | undefined {
  const trimmed = value.trim()
  if (!/^\d+$/.test(trimmed)) return undefined
  const days = parseInt(trimmed, 10)
  return days > 0 ? days : undefined
}

/**
 * `people.update` writes every column on each call (a missing field becomes NULL),
 * so the payload always carries the whole form, with empty fields left out.
 */
export function buildPersonPayload(form: PersonForm): PersonPayload {
  return {
    name: form.name.trim(),
    role: text(form.role),
    email: text(form.email),
    color: text(form.color),
    phone: text(form.phone),
    company: text(form.company),
    companyId: form.companyId.trim() || null,
    jobTitle: text(form.jobTitle),
    linkedin: text(form.linkedin),
    tags: text(joinTags(parseTags(form.tags))),
    expertIn: text(joinTags(parseTags(form.expertIn))),
    lastContact: text(form.lastContact),
    goal: text(form.goal),
    contactFrequencyDays: parseCadenceDays(form.contactFrequencyDays),
    notes: text(form.notes),
  }
}

/** Comma-separated list → trimmed, de-duplicated values in their original order. */
export function parseTags(value: string | null | undefined): string[] {
  if (!value) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const part of value.split(',')) {
    const tag = part.trim()
    if (!tag || seen.has(tag)) continue
    seen.add(tag)
    out.push(tag)
  }
  return out
}

/** Same separator the web writes. */
export const joinTags = (tags: string[]): string => tags.join(', ')

export function toggleTag(value: string, tag: string): string {
  const clean = tag.trim()
  if (!clean) return value
  const tags = parseTags(value)
  return joinTags(tags.includes(clean) ? tags.filter((t) => t !== clean) : [...tags, clean])
}

/** A stored LinkedIn value may be a bare handle or a URL without a scheme. */
export function linkedinUrl(value: string | null | undefined): string | null {
  const trimmed = value?.trim()
  if (!trimmed) return null
  if (/^https?:\/\//i.test(trimmed)) return trimmed
  if (/linkedin\.com/i.test(trimmed)) return `https://${trimmed.replace(/^\/+/, '')}`
  return `https://www.linkedin.com/in/${encodeURIComponent(trimmed.replace(/^@/, ''))}`
}

/** `tel:` link without the spaces and dashes a dialer may choke on. */
export function telUrl(phone: string | null | undefined): string | null {
  const cleaned = (phone ?? '').replace(/[^\d+*#]/g, '')
  return cleaned ? `tel:${cleaned}` : null
}

export function mailtoUrl(email: string | null | undefined): string | null {
  const trimmed = email?.trim()
  return trimmed ? `mailto:${trimmed}` : null
}

// ─── People list filters ─────────────────────────────────────────────────────

export type PeopleSortField = 'name' | 'company' | 'lastContact'
export type PeopleSortDir = 'asc' | 'desc'
export type LastContactPreset = '' | '7d' | '30d' | '90d+'

export type PeopleFilters = {
  search: string
  tags: string[]
  goal: string
  contactNow: boolean
  lastContactPreset: LastContactPreset
}

export const EMPTY_PEOPLE_FILTERS: PeopleFilters = {
  search: '',
  tags: [],
  goal: '',
  contactNow: false,
  lastContactPreset: '',
}

export const LAST_CONTACT_PRESETS: { value: LastContactPreset; label: string }[] = [
  { value: '', label: 'כל הזמנים' },
  { value: '7d', label: '7 ימים' },
  { value: '30d', label: '30 ימים' },
  { value: '90d+', label: 'מעל 90 יום' },
]

export const PEOPLE_SORT_LABEL: Record<PeopleSortField, string> = {
  name: 'שם',
  company: 'חברה',
  lastContact: 'קשר אחרון',
}

function daysAgo(now: Date, days: number): string {
  const d = new Date(now)
  d.setDate(d.getDate() - days)
  // Local calendar day: toISOString() would give yesterday just after midnight in Israel.
  const month = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${d.getFullYear()}-${month}-${day}`
}

export function lastContactPresetToDates(
  preset: LastContactPreset,
  now = new Date(),
): { lastContactAfter?: string; lastContactBefore?: string } {
  if (preset === '7d') return { lastContactAfter: daysAgo(now, 7) }
  if (preset === '30d') return { lastContactAfter: daysAgo(now, 30) }
  if (preset === '90d+') return { lastContactBefore: daysAgo(now, 90) }
  return {}
}

/** True when only the search box narrows the list (the web's "הכל" chip). */
export function isAllQuickFilter(filters: PeopleFilters): boolean {
  return (
    !filters.contactNow &&
    !filters.goal &&
    filters.tags.length === 0 &&
    !filters.lastContactPreset
  )
}

export type PeopleQuery = {
  page: number
  pageSize: number
  sortBy: PeopleSortField
  sortDir: PeopleSortDir
  search?: string
  tags?: string[]
  goal?: string
  contactNow?: boolean
  lastContactAfter?: string
  lastContactBefore?: string
}

export const PEOPLE_PAGE_SIZE = 50

/** Input for `people.listPaginated`; empty filters are left out, never sent as '' or false. */
export function buildPeopleQuery(
  filters: PeopleFilters,
  sort: { sortBy: PeopleSortField; sortDir: PeopleSortDir },
  page: number,
  now = new Date(),
): PeopleQuery {
  const search = filters.search.trim()
  return {
    page: Math.max(1, Math.floor(page)),
    pageSize: PEOPLE_PAGE_SIZE,
    sortBy: sort.sortBy,
    sortDir: sort.sortDir,
    ...(search ? { search } : {}),
    ...(filters.tags.length > 0 ? { tags: filters.tags } : {}),
    ...(filters.goal ? { goal: filters.goal } : {}),
    ...(filters.contactNow ? { contactNow: true } : {}),
    ...lastContactPresetToDates(filters.lastContactPreset, now),
  }
}

/** Tapping the active sort flips its direction; a new field starts ascending. */
export function nextSort(
  current: { sortBy: PeopleSortField; sortDir: PeopleSortDir },
  field: PeopleSortField,
): { sortBy: PeopleSortField; sortDir: PeopleSortDir } {
  if (current.sortBy === field) {
    return { sortBy: field, sortDir: current.sortDir === 'asc' ? 'desc' : 'asc' }
  }
  return { sortBy: field, sortDir: 'asc' }
}

/** Appends a page, dropping rows already loaded (a row can shift pages between requests). */
export function appendPage<T extends { id: string }>(current: T[], next: T[]): T[] {
  const seen = new Set(current.map((row) => row.id))
  return [...current, ...next.filter((row) => !seen.has(row.id))]
}

// ─── Meetings and dates ──────────────────────────────────────────────────────

type MeetingLike = { date: string; time?: string | null }

/** Upcoming first (soonest on top), then past (newest on top), like the web project page. */
export function orderMeetingsUpcomingThenPast<T extends MeetingLike>(
  meetings: T[],
  today: string,
): { upcoming: T[]; past: T[] } {
  const byDateTime = (a: T, b: T) =>
    a.date === b.date ? (a.time ?? '').localeCompare(b.time ?? '') : a.date.localeCompare(b.date)
  const upcoming = meetings.filter((m) => m.date >= today).sort(byDateTime)
  const past = meetings.filter((m) => m.date < today).sort((a, b) => byDateTime(b, a))
  return { upcoming, past }
}

/** `2026-03-09…` → `9.3.26`. Returns the input when it is not a calendar day. */
export function shortDateLabel(value: string | null | undefined): string {
  if (!value) return ''
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value)
  if (!match) return value
  return `${Number(match[3])}.${Number(match[2])}.${match[1].slice(2)}`
}

/** Notion page id (dashed or not) → notion.so URL. */
export function notionPageUrl(pageId: string): string {
  return `https://www.notion.so/${pageId.replace(/-/g, '')}`
}

/** How many rows of a list point at each project. */
export function countByProject(rows: { projectId?: string | null }[]): Map<string, number> {
  const counts = new Map<string, number>()
  for (const row of rows) {
    if (!row.projectId) continue
    counts.set(row.projectId, (counts.get(row.projectId) ?? 0) + 1)
  }
  return counts
}

export type WorldNode = { id: string; name: string; children?: { id: string; name: string }[] }

/** Worlds with their workspaces flattened into one pick list, world first. */
export function flattenWorlds(tree: WorldNode[]): { id: string; label: string }[] {
  return tree.flatMap((world) => [
    { id: world.id, label: world.name },
    ...(world.children ?? []).map((child) => ({ id: child.id, label: `${world.name} · ${child.name}` })),
  ])
}
