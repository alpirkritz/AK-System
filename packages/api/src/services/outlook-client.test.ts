import { describe, it, expect, vi, afterEach } from 'vitest'
import { searchMail, listCalendar, getMe, OutlookApiError } from './outlook-client'

type Handler = (url: string, init: RequestInit) => Promise<unknown>
function mockFetch(handler: Handler) {
  vi.stubGlobal('fetch', vi.fn(handler as unknown as typeof fetch))
}
function jsonRes(body: unknown, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body }
}

afterEach(() => vi.unstubAllGlobals())

describe('outlook-client', () => {
  it('sends Bearer + Israel timezone and parses mail', async () => {
    let captured: { url: string; init: RequestInit } | undefined
    mockFetch(async (url, init) => {
      captured = { url, init }
      return jsonRes({ value: [{ Id: '1', Subject: 'Hi', ReceivedDateTime: 'x', IsRead: false }] })
    })
    const res = await searchMail('TKN', { query: 'budget' })
    expect(res[0].Subject).toBe('Hi')
    const headers = captured!.init.headers as Record<string, string>
    expect(headers.Authorization).toBe('Bearer TKN')
    expect(headers.Prefer).toContain('Israel Standard Time')
    expect(String(captured!.url)).toContain('%24search=%22budget%22')
  })

  it('follows @odata.nextLink paging', async () => {
    const calls: string[] = []
    mockFetch(async (url) => {
      calls.push(String(url))
      if (calls.length === 1) {
        return jsonRes({
          value: [{ Id: 'a' }],
          '@odata.nextLink': 'https://outlook.office.com/api/v2.0/me/calendarview?page=2',
        })
      }
      return jsonRes({ value: [{ Id: 'b' }] })
    })
    const ev = await listCalendar('TKN', { start: '2026-11-30T00:00:00', end: '2026-12-07T00:00:00' })
    expect(ev.map((e) => e.Id)).toEqual(['a', 'b'])
    expect(calls).toHaveLength(2)
    expect(calls[1]).toContain('page=2')
  })

  it('throws OutlookApiError on a non-ok response', async () => {
    mockFetch(async () => jsonRes({ error: 'x' }, 401))
    await expect(getMe('TKN')).rejects.toBeInstanceOf(OutlookApiError)
  })
})
