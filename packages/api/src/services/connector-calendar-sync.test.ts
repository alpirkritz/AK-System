import { describe, it, expect, vi, beforeEach } from 'vitest'

const api = vi.hoisted(() => ({ withOutlook: vi.fn() }))
const client = vi.hoisted(() => ({ listCalendar: vi.fn() }))
vi.mock('./outlook-api', () => api)
vi.mock('./outlook-client', () => client)

import { getDb, outlookCalendarSnapshot } from '@ak-system/database'
import { syncOutlookCalendar, getCalendarSnapshot } from './connector-calendar-sync'

const ev = (Id: string, Subject: string, start: string) => ({
  Id,
  Subject,
  Start: { DateTime: start, TimeZone: 'Israel Standard Time' },
  End: { DateTime: start, TimeZone: 'Israel Standard Time' },
  IsAllDay: false,
  ResponseStatus: { Response: 'Organizer' },
})

beforeEach(async () => {
  await getDb().delete(outlookCalendarSnapshot)
  api.withOutlook.mockReset()
  client.listCalendar.mockReset()
  // withOutlook just runs the callback with a dummy token
  api.withOutlook.mockImplementation((fn: (t: string) => unknown) => fn('T'))
})

describe('connector-calendar-sync', () => {
  it('inserts snapshot rows from the calendar', async () => {
    client.listCalendar.mockResolvedValue([ev('e1', 'Sync', '2026-12-01T10:00:00'), ev('e2', '1:1', '2026-12-01T13:00:00')])
    const r = await syncOutlookCalendar()
    expect(r.synced).toBe(2)
    const snap = await getCalendarSnapshot()
    expect(snap.map((s) => s.eventId)).toEqual(['e1', 'e2'])
  })

  it('upserts without duplicating on re-sync', async () => {
    client.listCalendar.mockResolvedValue([ev('e1', 'Sync', '2026-12-01T10:00:00')])
    await syncOutlookCalendar()
    client.listCalendar.mockResolvedValue([ev('e1', 'Sync (renamed)', '2026-12-01T10:00:00')])
    await syncOutlookCalendar()
    const snap = await getCalendarSnapshot()
    expect(snap).toHaveLength(1)
    expect(snap[0].subject).toBe('Sync (renamed)')
  })

  it('reads a window from the snapshot', async () => {
    client.listCalendar.mockResolvedValue([
      ev('a', 'Past', '2026-11-20T10:00:00'),
      ev('b', 'Soon', '2026-12-02T10:00:00'),
    ])
    await syncOutlookCalendar()
    const win = await getCalendarSnapshot({ from: '2026-12-01T00:00:00', to: '2026-12-31T00:00:00' })
    expect(win.map((s) => s.eventId)).toEqual(['b'])
  })
})
