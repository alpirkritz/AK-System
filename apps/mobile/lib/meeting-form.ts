/**
 * Pure helpers for the meeting form and for turning action items into tasks.
 *
 * `meetings.update` (packages/api/src/routers/meetings.ts) rewrites the whole row: an omitted
 * `recurring` / `recurrenceDay` / `projectId` / `typeId` / `notes` is stored as null, and a
 * manual meeting with no `recurring` is taken out of its series. So every save sends all of
 * them. `notes` is `string | undefined` in the zod schema — null is rejected.
 */

export type MeetingFormValues = {
  title: string
  date: string
  time: string
  recurring: string | null
  recurrenceDay: string | null
  projectId: string | null
  typeId: string | null
  notes: string
}

export type MeetingWriteInput = {
  title: string
  date: string
  time: string
  recurring: string | null
  recurrenceDay: string | null
  projectId: string | null
  typeId: string | null
  /** Omitted (never null) when empty — the server then stores null. */
  notes?: string
}

type MeetingRowLike = {
  title?: string | null
  date?: string | null
  time?: string | null
  recurring?: string | null
  recurrenceDay?: string | null
  projectId?: string | null
  typeId?: string | null
  notes?: string | null
}

export function meetingFormFromRow(row: MeetingRowLike): MeetingFormValues {
  return {
    title: row.title ?? '',
    date: row.date ?? '',
    time: row.time || '09:00',
    recurring: row.recurring ?? null,
    recurrenceDay: row.recurrenceDay ?? null,
    projectId: row.projectId ?? null,
    typeId: row.typeId ?? null,
    notes: row.notes ?? '',
  }
}

/** Fields shared by `meetings.create` and `meetings.update`. `peopleIds` is added by the caller. */
export function buildMeetingWriteInput(form: MeetingFormValues): MeetingWriteInput {
  const recurring = form.recurring || null
  const input: MeetingWriteInput = {
    title: form.title.trim(),
    date: form.date,
    time: form.time || '09:00',
    recurring,
    // A weekday only means something on a recurring meeting.
    recurrenceDay: recurring ? (form.recurrenceDay ?? null) : null,
    projectId: form.projectId || null,
    typeId: form.typeId || null,
  }
  if (form.notes.trim()) input.notes = form.notes
  return input
}

/** `meetings.update` input. `peopleIds` is left out on purpose: attendees are attached and
 * detached one by one, and sending the list would also drop the owner's own link. */
export function buildMeetingUpdateInput(id: string, form: MeetingFormValues): MeetingWriteInput & { id: string } {
  return { id, ...buildMeetingWriteInput(form) }
}

// ── Action item → task ──────────────────────────────────────────────────────

// Copy of the helper from packages/api - keep in sync
export function derivePriorityFromContext(content: string): 'high' | 'medium' | 'low' {
  const lower = content.toLowerCase()
  const urgentKeywords = [
    'דחוף',
    'urgent',
    'asap',
    'היום',
    'עכשיו',
    'מיידי',
    'critical',
    'today',
    'now',
    'immediately',
  ]
  return urgentKeywords.some((kw) => lower.includes(kw)) ? 'high' : 'medium'
}

function normalizeName(name: string): string {
  return name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
}

// Copy of packages/api/src/lib/self-identity.ts (`isSelfPersonName`) - keep in sync.
const OWNER_ALIASES = ['Alpir Kritzler', 'אלפיר קריצלר', 'Alpir', 'אלפיר']
const FIRST_NAMES = new Set(['alpir', 'אלפיר'])
const LAST_NAMES = new Set(['kritzler', 'kritzer', 'קריצלר'])

/** True when `name` is the app owner. `selfName` is the owner's contact row name (`people.me`). */
export function isSelfName(name: string | null | undefined, selfName?: string | null): boolean {
  const norm = normalizeName((name ?? '').replace(/\([^)]*\)|\[[^\]]*\]/g, ' '))
  if (!norm) return false
  const exact = new Set([selfName ?? '', ...OWNER_ALIASES].map(normalizeName).filter(Boolean))
  if (exact.has(norm)) return true
  const tokens = norm.split(' ')
  if (tokens.length !== 2) return false
  const [x, y] = tokens as [string, string]
  const isLast = (t: string) => LAST_NAMES.has(t) || t === 'k'
  return (FIRST_NAMES.has(x) && isLast(y)) || (FIRST_NAMES.has(y) && LAST_NAMES.has(x))
}

/**
 * Who an action item's task belongs to (web `matchTaskAssigneeId`): the owner's own items go
 * to his contact row, other names must match a contact exactly. Null when nobody matches.
 */
export function matchTaskAssigneeId(
  ownerName: string | null | undefined,
  people: { id: string; name: string }[],
  self?: { id: string; name: string } | null,
): string | null {
  if (!ownerName?.trim()) return null
  if (isSelfName(ownerName, self?.name)) {
    return self?.id ?? people.find((p) => isSelfName(p.name))?.id ?? null
  }
  const normalized = ownerName.trim().toLowerCase()
  const match = people.find((p) => p.name.toLowerCase() === normalized)
  return match && !isSelfName(match.name, self?.name) ? match.id : null
}

/** Action items that still need a task: not linked yet and not dismissed under התחייבויות. */
export function pendingActionItems<T extends { taskId?: string | null; dismissed?: boolean }>(
  items: T[],
): Array<T & { index: number }> {
  return items
    .map((item, index) => ({ ...item, index }))
    .filter((item) => !item.taskId && !item.dismissed)
}
