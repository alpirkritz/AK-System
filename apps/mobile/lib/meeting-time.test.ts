import { describe, expect, it } from 'vitest'
import {
  clockFromTime,
  formatDuration,
  formatTimeRange,
  groupPastMeetings,
  groupUpcomingMeetings,
  isPastMeeting,
  isThisWeekMeeting,
  isTodayMeeting,
  meetingMatchesSearch,
  weekdayName,
} from './meeting-time'

// Wednesday 23 September 2026, 10:30 local. Week = Sun 20 … Sat 26.
const NOW = new Date(2026, 8, 23, 10, 30)

describe('clockFromTime', () => {
  it('keeps a wall clock and pads it', () => {
    expect(clockFromTime('9:05')).toBe('09:05')
    expect(clockFromTime('14:30')).toBe('14:30')
    expect(clockFromTime('14:30:00')).toBe('14:30')
  })

  it('reads the local clock out of an ISO timestamp', () => {
    const iso = new Date(2026, 8, 23, 21, 15).toISOString()
    expect(clockFromTime(iso)).toBe('21:15')
  })

  it('returns null for nothing usable', () => {
    expect(clockFromTime(null)).toBeNull()
    expect(clockFromTime('')).toBeNull()
    expect(clockFromTime('soon')).toBeNull()
  })
})

describe('isPastMeeting', () => {
  it('keeps a meeting upcoming until its end time passes', () => {
    expect(isPastMeeting('2026-09-23', '09:00', '11:00', NOW)).toBe(false)
    expect(isPastMeeting('2026-09-23', '09:00', '10:00', NOW)).toBe(true)
  })

  it('treats a meeting without an end as one hour long', () => {
    expect(isPastMeeting('2026-09-23', '09:45', null, NOW)).toBe(false)
    expect(isPastMeeting('2026-09-23', '09:15', null, NOW)).toBe(true)
  })

  it('accepts an ISO end time from calendar sync', () => {
    const endLater = new Date(2026, 8, 23, 12, 0).toISOString()
    const endEarlier = new Date(2026, 8, 23, 10, 0).toISOString()
    expect(isPastMeeting('2026-09-23', '09:00', endLater, NOW)).toBe(false)
    expect(isPastMeeting('2026-09-23', '09:00', endEarlier, NOW)).toBe(true)
  })

  it('splits other days by date', () => {
    expect(isPastMeeting('2026-09-22', '23:00', null, NOW)).toBe(true)
    expect(isPastMeeting('2026-09-24', '00:00', null, NOW)).toBe(false)
    expect(isPastMeeting('9999-12-31', '09:00', null, NOW)).toBe(false)
  })

  it('is not past when the date is unreadable', () => {
    expect(isPastMeeting('', '09:00', null, NOW)).toBe(false)
  })
})

describe('time buckets', () => {
  const m = (id: string, date: string) => ({ id, date })

  it('groups upcoming meetings and drops empty buckets', () => {
    const sections = groupUpcomingMeetings(
      [
        m('today', '2026-09-23'),
        m('tomorrow', '2026-09-24'),
        m('sat', '2026-09-26'),
        m('nextSun', '2026-09-27'),
        m('nextSat', '2026-10-03'),
        m('far', '2026-10-04'),
      ],
      NOW,
    )
    expect(sections.map((s) => [s.label, s.items.map((i) => i.id)])).toEqual([
      ['היום', ['today']],
      ['מחר', ['tomorrow']],
      ['השבוע', ['sat']],
      ['שבוע הבא', ['nextSun', 'nextSat']],
      ['מאוחר יותר', ['far']],
    ])
    expect(groupUpcomingMeetings([m('far', '2026-12-01')], NOW).map((s) => s.key)).toEqual(['later'])
  })

  it('groups past meetings', () => {
    const sections = groupPastMeetings(
      [
        m('earlierToday', '2026-09-23'),
        m('yesterday', '2026-09-22'),
        m('sunday', '2026-09-20'),
        m('lastWeek', '2026-09-15'),
        m('lastMonth', '2026-08-30'),
      ],
      NOW,
    )
    expect(sections.map((s) => [s.label, s.items.map((i) => i.id)])).toEqual([
      ['אתמול', ['yesterday']],
      ['השבוע', ['earlierToday', 'sunday']],
      ['החודש', ['lastWeek']],
      ['מוקדם יותר', ['lastMonth']],
    ])
  })

  it('answers the quick filters', () => {
    expect(isTodayMeeting(m('a', '2026-09-23'), NOW)).toBe(true)
    expect(isTodayMeeting(m('a', '2026-09-24'), NOW)).toBe(false)
    expect(isThisWeekMeeting(m('a', '2026-09-26'), NOW)).toBe(true)
    expect(isThisWeekMeeting(m('a', '2026-09-27'), NOW)).toBe(false)
    expect(isThisWeekMeeting(m('a', '2026-09-22'), NOW)).toBe(false)
  })
})

describe('meetingMatchesSearch', () => {
  const meeting = { title: 'Weekly Sync', peopleNames: ['דנה לוי'], projectName: 'Atlas' }

  it('matches title, people and project, case-insensitively', () => {
    expect(meetingMatchesSearch(meeting, 'weekly')).toBe(true)
    expect(meetingMatchesSearch(meeting, 'דנה')).toBe(true)
    expect(meetingMatchesSearch(meeting, ' atlas ')).toBe(true)
    expect(meetingMatchesSearch(meeting, 'budget')).toBe(false)
  })

  it('matches everything on an empty query', () => {
    expect(meetingMatchesSearch({ title: null }, '  ')).toBe(true)
  })
})

describe('formatting', () => {
  it('formats a duration from either end-time form', () => {
    expect(formatDuration('2026-09-23', '09:00', '09:45')).toBe('45 דק׳')
    expect(formatDuration('2026-09-23', '09:00', '10:30')).toBe('1ש׳ 30דק׳')
    expect(formatDuration('2026-09-23', '09:00', new Date(2026, 8, 23, 11, 0).toISOString())).toBe('2 שעות')
    expect(formatDuration('2026-09-23', '09:00', null)).toBe('')
    expect(formatDuration('2026-09-23', '09:00', '08:00')).toBe('')
  })

  it('formats a time range', () => {
    expect(formatTimeRange('10:30', '11:00')).toBe('10:30–11:00')
    expect(formatTimeRange('10:30', null)).toBe('10:30')
  })

  it('names the weekday of a date', () => {
    expect(weekdayName('2026-09-23')).toBe('Wednesday')
    expect(weekdayName('nope')).toBeNull()
  })
})
