/**
 * The harness clock (spec: harness-hardening, section D).
 *
 * "Today", and the day an event happened, are days in the owner's timezone. A run at 00:30
 * local time is already tomorrow in Israel while still yesterday in UTC; reasoning in UTC
 * made late-night runs talk about the wrong day.
 */
import { getDefaultTimezone, localMidnightToUtc } from './calendar-dates'

export { localMidnightToUtc }

const DAY_MS = 86400000

/** YYYY-MM-DD of an instant (Date, epoch ms, or ISO timestamp) in the owner's timezone. */
export function localDay(instant: Date | number | string, timeZone = getDefaultTimezone()): string {
  const date = instant instanceof Date ? instant : new Date(instant)
  return new Intl.DateTimeFormat('en-CA', { timeZone }).format(date)
}

/** Minutes since local midnight of an instant in the owner's timezone. */
export function localMinuteOfDay(instant: Date, timeZone = getDefaultTimezone()): number {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', minute: 'numeric', hour12: false }).formatToParts(instant)
  const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? 0) % 24
  const minute = Number(parts.find((p) => p.type === 'minute')?.value ?? 0)
  return hour * 60 + minute
}

/** Calendar arithmetic on a YYYY-MM-DD day. */
export function addDays(dayIso: string, days: number): string {
  const [y, m, d] = dayIso.slice(0, 10).split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10)
}

/** Whole days from day `a` to day `b` (positive when `b` is later). Both are read as calendar days. */
export function daysBetween(aIso: string, bIso: string): number {
  const day = (iso: string) => {
    const [y, m, d] = iso.slice(0, 10).split('-').map(Number)
    return Date.UTC(y, m - 1, d)
  }
  return Math.round((day(bIso) - day(aIso)) / DAY_MS)
}

/** UTC ISO timestamp of local midnight that starts `dayIso`: the cut-off for "created before this day". */
export function localDayStartIso(dayIso: string, timeZone = getDefaultTimezone()): string {
  return localMidnightToUtc(dayIso, timeZone).toISOString()
}
