import { describe, expect, it } from 'vitest'
import { addDays, daysBetween, localDay, localDayStartIso, localMinuteOfDay } from './local-day'

const TZ = 'Asia/Jerusalem'

describe('localDay', () => {
  it('reads a late-evening UTC instant as the next local day', () => {
    expect(localDay(new Date('2026-11-30T22:30:00Z'), TZ)).toBe('2026-12-01')
    expect(localDay(new Date('2026-11-30T21:30:00Z'), TZ)).toBe('2026-11-30')
  })

  it('takes epoch milliseconds and ISO strings as well as dates', () => {
    const instant = new Date('2026-11-30T23:30:00Z')
    expect(localDay(instant.getTime(), TZ)).toBe('2026-12-01')
    expect(localDay(instant.toISOString(), TZ)).toBe('2026-12-01')
  })

  it('follows daylight saving', () => {
    // Summer: UTC+3, so 21:30Z is already past local midnight.
    expect(localDay(new Date('2026-07-10T21:30:00Z'), TZ)).toBe('2026-07-11')
  })
})

describe('day arithmetic', () => {
  it('adds and subtracts calendar days across month and year ends', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28')
  })

  it('counts whole days between two days', () => {
    expect(daysBetween('2026-11-01', '2026-11-30')).toBe(29)
    expect(daysBetween('2026-11-30', '2026-11-01')).toBe(-29)
  })

  it('gives the UTC instant at which a local day starts', () => {
    expect(localDayStartIso('2026-12-01', TZ)).toBe('2026-11-30T22:00:00.000Z')
    expect(localDayStartIso('2026-07-11', TZ)).toBe('2026-07-10T21:00:00.000Z')
  })

  it('reports the local minute of the day', () => {
    expect(localMinuteOfDay(new Date('2026-11-30T22:30:00Z'), TZ)).toBe(30)
    expect(localMinuteOfDay(new Date('2026-11-30T20:15:00Z'), TZ)).toBe(22 * 60 + 15)
  })
})
