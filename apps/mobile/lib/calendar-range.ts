/**
 * Pure helpers for the calendar screen: the visible date range and how the event sheet
 * reads an event's location and description (web: app/calendar/page.tsx and
 * components/EventDetailPanel.tsx).
 */
import { addDays } from './meeting-time'

export type CalendarRangeKey = 'day' | '3days' | 'week'

export const RANGE_DAYS: Record<CalendarRangeKey, number> = { day: 1, '3days': 3, week: 7 }

function startOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate())
}

/** First and last day shown. A week runs Sunday → Saturday around the anchor. */
export function calendarRange(anchor: Date, range: CalendarRangeKey): { start: Date; end: Date } {
  const day = startOfDay(anchor)
  const start = range === 'week' ? addDays(day, -day.getDay()) : day
  return { start, end: addDays(start, RANGE_DAYS[range] - 1) }
}

/** Anchor after stepping one range back (-1) or forward (1). */
export function shiftAnchor(anchor: Date, range: CalendarRangeKey, direction: -1 | 1): Date {
  return addDays(startOfDay(anchor), direction * RANGE_DAYS[range])
}

/** A location that is really a video-call link. */
export function isJoinLink(location: string): boolean {
  return (
    location.startsWith('http') ||
    location.includes('meet.google') ||
    location.includes('zoom.us') ||
    location.includes('teams.microsoft')
  )
}

export function meetingLinkLabel(url: string): string {
  if (url.includes('meet.google')) return 'Google Meet — לחץ להצטרפות'
  if (url.includes('zoom.us')) return 'Zoom — לחץ להצטרפות'
  if (url.includes('teams.microsoft')) return 'Teams — לחץ להצטרפות'
  return url
}

/** What tapping the location opens: the call link itself, or the place in Google Maps. */
export function locationUrl(location: string): string {
  const trimmed = location.trim()
  if (!isJoinLink(trimmed)) return `https://maps.google.com/?q=${encodeURIComponent(trimmed)}`
  return /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
}

/** Calendar descriptions arrive as HTML; keep the text and the line breaks. */
export function descriptionToText(description: string | null | undefined): string {
  if (!description) return ''
  return description
    .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}
