import { describe, expect, it } from 'vitest'
import {
  calendarRange,
  descriptionToText,
  isJoinLink,
  locationUrl,
  meetingLinkLabel,
  shiftAnchor,
} from './calendar-range'
import { dayKey } from './meeting-time'

// Wednesday 23 September 2026.
const WED = new Date(2026, 8, 23, 15, 45)

describe('calendarRange', () => {
  const keys = (r: { start: Date; end: Date }) => [dayKey(r.start), dayKey(r.end)]

  it('covers one day or three from the anchor', () => {
    expect(keys(calendarRange(WED, 'day'))).toEqual(['2026-09-23', '2026-09-23'])
    expect(keys(calendarRange(WED, '3days'))).toEqual(['2026-09-23', '2026-09-25'])
  })

  it('snaps a week to Sunday through Saturday', () => {
    expect(keys(calendarRange(WED, 'week'))).toEqual(['2026-09-20', '2026-09-26'])
    expect(keys(calendarRange(new Date(2026, 8, 20), 'week'))).toEqual(['2026-09-20', '2026-09-26'])
  })

  it('steps by the size of the range, across a month end', () => {
    expect(dayKey(shiftAnchor(WED, 'day', -1))).toBe('2026-09-22')
    expect(dayKey(shiftAnchor(WED, '3days', 1))).toBe('2026-09-26')
    expect(dayKey(shiftAnchor(WED, 'week', 1))).toBe('2026-09-30')
    expect(keys(calendarRange(shiftAnchor(WED, 'week', 1), 'week'))).toEqual(['2026-09-27', '2026-10-03'])
  })
})

describe('event location', () => {
  it('tells a call link from a place', () => {
    expect(isJoinLink('https://zoom.us/j/1')).toBe(true)
    expect(isJoinLink('meet.google.com/abc-defg-hij')).toBe(true)
    expect(isJoinLink('רוטשילד 1, תל אביב')).toBe(false)
  })

  it('opens the link itself, adding a scheme when missing', () => {
    expect(locationUrl('https://zoom.us/j/1')).toBe('https://zoom.us/j/1')
    expect(locationUrl('meet.google.com/abc')).toBe('https://meet.google.com/abc')
  })

  it('opens a place in maps', () => {
    expect(locationUrl('Rothschild 1')).toBe('https://maps.google.com/?q=Rothschild%201')
  })

  it('labels the known providers', () => {
    expect(meetingLinkLabel('https://meet.google.com/abc')).toBe('Google Meet — לחץ להצטרפות')
    expect(meetingLinkLabel('https://example.com/x')).toBe('https://example.com/x')
  })
})

describe('descriptionToText', () => {
  it('drops markup and scripts, keeps line breaks', () => {
    expect(descriptionToText('<p>שלום<br>עולם</p><script>alert(1)</script><a href="x">link</a> &amp; more')).toBe(
      'שלום\nעולם\nlink & more',
    )
  })

  it('returns an empty string for nothing', () => {
    expect(descriptionToText(null)).toBe('')
    expect(descriptionToText('  ')).toBe('')
  })
})
