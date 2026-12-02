/**
 * Pure meeting-list helpers, mirroring the web:
 * - past/upcoming split: apps/web/src/app/meetings/page.tsx (`isPastMeeting`)
 * - end-time normalising: apps/web/src/lib/clock-time.ts
 * - time buckets: apps/web/src/app/meetings/lib/temporal-grouping.ts (week starts on Sunday)
 * - search: apps/web/src/app/meetings/lib/search.ts
 * No date library: days are compared as local YYYY-MM-DD keys.
 */

/** Sentinel date the server gives a meeting that has no date yet. */
export const NO_DATE = '9999-12-31'

/** Same weekday list as `DAYS_HE` in packages/types (keep in sync). */
export const DAYS_HE: Record<string, string> = {
  Monday: 'שני',
  Tuesday: 'שלישי',
  Wednesday: 'רביעי',
  Thursday: 'חמישי',
  Friday: 'שישי',
}

const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

export function dayKey(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

/** Local midnight of a YYYY-MM-DD key, or null when it is not a calendar day. */
export function parseDayKey(value: string | null | undefined): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value ?? '')
  if (!match) return null
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
  return Number.isNaN(date.getTime()) ? null : date
}

export function addDays(date: Date, days: number): Date {
  const d = new Date(date)
  d.setDate(d.getDate() + days)
  return d
}

/** English weekday name of a YYYY-MM-DD day ("Monday"), or null. */
export function weekdayName(date: string): string | null {
  const d = parseDayKey(date)
  return d ? WEEKDAY_NAMES[d.getDay()]! : null
}

/**
 * `meetings.endTime` is either "HH:MM" (manual) or a full ISO timestamp (calendar sync).
 * Returns the local wall clock "HH:MM", or null.
 */
export function clockFromTime(value: string | null | undefined): string | null {
  if (!value) return null
  const trimmed = value.trim()
  if (/^\d{1,2}:\d{2}$/.test(trimmed)) return trimmed.padStart(5, '0')
  if (trimmed.includes('T')) {
    const d = new Date(trimmed)
    if (!Number.isNaN(d.getTime())) {
      return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
    }
  }
  const m = trimmed.match(/^(\d{1,2}):(\d{2})/)
  return m ? `${m[1]!.padStart(2, '0')}:${m[2]}` : null
}

/** "10:30–11:00" when an end exists, otherwise just the start. */
export function formatTimeRange(start: string | null | undefined, end: string | null | undefined): string {
  const s = start ?? ''
  const e = clockFromTime(end)
  return e ? `${s}–${e}` : s
}

function clockParts(value: string | null | undefined): [number, number] {
  const [h, m] = (value || '00:00').split(':').map(Number)
  return [Number.isFinite(h) ? (h as number) : 0, Number.isFinite(m) ? (m as number) : 0]
}

/**
 * A meeting is past only once its end time has passed. Without an end time it counts as
 * one hour long, so a meeting in progress stays "upcoming".
 */
export function isPastMeeting(
  date: string,
  time: string | null | undefined,
  endTime?: string | null,
  now: Date = new Date(),
): boolean {
  const day = parseDayKey(date)
  if (!day) return false
  const [sh, sm] = clockParts(time)
  let endH = sh + 1
  let endM = sm
  const endClock = clockFromTime(endTime)
  if (endClock) {
    ;[endH, endM] = clockParts(endClock)
  }
  day.setHours(endH, endM, 0, 0)
  return day < now
}

/** Start instant in ms, for sorting. */
export function meetingStartMs(date: string, time: string | null | undefined): number {
  const day = parseDayKey(date)
  if (!day) return 0
  const [h, m] = clockParts(time)
  day.setHours(h, m, 0, 0)
  return day.getTime()
}

/** "45 דק׳" / "1ש׳ 30דק׳" / "2 שעות", or '' when there is no usable end. */
export function formatDuration(
  date: string,
  time: string | null | undefined,
  endTime: string | null | undefined,
): string {
  const endClock = clockFromTime(endTime)
  if (!endClock) return ''
  const [sh, sm] = clockParts(time)
  const [eh, em] = clockParts(endClock)
  const mins = eh * 60 + em - (sh * 60 + sm)
  if (!Number.isFinite(mins) || mins <= 0) return ''
  if (mins < 60) return `${mins} דק׳`
  const h = Math.floor(mins / 60)
  const m = mins % 60
  return m ? `${h}ש׳ ${m}דק׳` : `${h} שעות`
}

type Dated = { date: string }

function weekBounds(now: Date) {
  const start = addDays(new Date(now.getFullYear(), now.getMonth(), now.getDate()), -now.getDay())
  return {
    today: dayKey(now),
    tomorrow: dayKey(addDays(now, 1)),
    yesterday: dayKey(addDays(now, -1)),
    weekStart: dayKey(start),
    weekEnd: dayKey(addDays(start, 6)),
    nextWeekEnd: dayKey(addDays(start, 13)),
    month: dayKey(now).slice(0, 7),
  }
}

export type MeetingSection<T> = { key: string; label: string; items: T[] }

/** Upcoming meetings → היום, מחר, השבוע, שבוע הבא, מאוחר יותר (empty buckets dropped). */
export function groupUpcomingMeetings<T extends Dated>(meetings: T[], now: Date = new Date()): MeetingSection<T>[] {
  const b = weekBounds(now)
  const sections: MeetingSection<T>[] = [
    { key: 'today', label: 'היום', items: [] },
    { key: 'tomorrow', label: 'מחר', items: [] },
    { key: 'thisWeek', label: 'השבוע', items: [] },
    { key: 'nextWeek', label: 'שבוע הבא', items: [] },
    { key: 'later', label: 'מאוחר יותר', items: [] },
  ]
  for (const m of meetings) {
    const day = m.date.slice(0, 10)
    if (day === b.today) sections[0]!.items.push(m)
    else if (day === b.tomorrow) sections[1]!.items.push(m)
    else if (day <= b.weekEnd) sections[2]!.items.push(m)
    else if (day <= b.nextWeekEnd) sections[3]!.items.push(m)
    else sections[4]!.items.push(m)
  }
  return sections.filter((s) => s.items.length > 0)
}

/** Past meetings → אתמול, השבוע, החודש, מוקדם יותר (empty buckets dropped). */
export function groupPastMeetings<T extends Dated>(meetings: T[], now: Date = new Date()): MeetingSection<T>[] {
  const b = weekBounds(now)
  const sections: MeetingSection<T>[] = [
    { key: 'p-yesterday', label: 'אתמול', items: [] },
    { key: 'p-thisWeek', label: 'השבוע', items: [] },
    { key: 'p-thisMonth', label: 'החודש', items: [] },
    { key: 'p-older', label: 'מוקדם יותר', items: [] },
  ]
  for (const m of meetings) {
    const day = m.date.slice(0, 10)
    if (day === b.yesterday) sections[0]!.items.push(m)
    else if (day >= b.weekStart && day <= b.weekEnd) sections[1]!.items.push(m)
    else if (day.slice(0, 7) === b.month && day < b.weekStart) sections[2]!.items.push(m)
    else sections[3]!.items.push(m)
  }
  return sections.filter((s) => s.items.length > 0)
}

export function isTodayMeeting(meeting: Dated, now: Date = new Date()): boolean {
  return meeting.date.slice(0, 10) === dayKey(now)
}

/** Today through the end of this week (Saturday). */
export function isThisWeekMeeting(meeting: Dated, now: Date = new Date()): boolean {
  const b = weekBounds(now)
  const day = meeting.date.slice(0, 10)
  return day >= b.today && day <= b.weekEnd
}

/** Case-insensitive partial match over title, participant names and project name. */
export function meetingMatchesSearch(
  meeting: { title?: string | null; peopleNames?: string[]; projectName?: string | null },
  query: string,
): boolean {
  const q = query.toLowerCase().trim()
  if (!q) return true
  if (meeting.title?.toLowerCase().includes(q)) return true
  if (meeting.peopleNames?.some((name) => name.toLowerCase().includes(q))) return true
  return Boolean(meeting.projectName?.toLowerCase().includes(q))
}

/** ISO-timestamp titles ("2026-08-11T10:26:00.000+03:00") read as a Hebrew date. */
export function formatMeetingTitle(title: string): string {
  if (!/^20\d{2}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(title)) return title
  const date = new Date(title)
  if (Number.isNaN(date.getTime())) return title
  return date.toLocaleString('he-IL', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}
