import { describe, expect, it } from 'vitest'
import { dayStartMs, decideHealthAction, evaluateWhatsappHealth, probeWithRecheck, REMIND_HOURS, type HealthInput } from './whatsapp-health'

const TZ = 'Asia/Jerusalem'
// 2026-11-14 20:30 Israel (UTC+2) = 18:30Z
const NOW = new Date('2026-11-14T18:30:00Z')
const H = 3_600_000
const ok = { connected: true, lastError: null }

function input(over: Partial<HealthInput>): HealthInput {
  return { status: ok, statusError: null, lastMessageTs: NOW.getTime() - H, now: NOW, timeZone: TZ, ...over }
}

describe('evaluateWhatsappHealth', () => {
  it('computes 07:00 local as the day start', () => {
    expect(new Date(dayStartMs(NOW, TZ)).toISOString()).toBe('2026-11-14T05:00:00.000Z')
  })

  it('is healthy when messages are arriving', () => {
    expect(evaluateWhatsappHealth(input({})).healthy).toBe(true)
  })

  it('flags "connected" but silent — the Bad MAC case', () => {
    const v = evaluateWhatsappHealth(input({ lastMessageTs: Date.parse('2026-11-12T12:18:00Z') }))
    expect(v.healthy).toBe(false)
    expect(v.problem).toBe('stale')
    expect(v.detail).toContain('2 ימים')
  })

  it('does not count night silence', () => {
    // 09:30 local, last message 23:00 the night before → only 2.5h since 07:00
    const morning = new Date('2026-11-14T07:30:00Z')
    const v = evaluateWhatsappHealth(input({ now: morning, lastMessageTs: Date.parse('2026-11-13T21:00:00Z') }))
    expect(v.healthy).toBe(true)
    // …but by 12:00 local with nothing since, it is a stall
    const noon = new Date('2026-11-14T10:00:00Z')
    expect(evaluateWhatsappHealth(input({ now: noon, lastMessageTs: Date.parse('2026-11-13T21:00:00Z') })).problem).toBe('stale')
  })

  it('alerts at once when the bridge says only a re-pair can help', () => {
    const v = evaluateWhatsappHealth(input({ status: { ...ok, needsRepair: true } }))
    expect(v.healthy).toBe(false)
    expect(v.problem).toBe('stale')
    expect(v.detail).toContain('QR')
  })

  it('includes the disconnect code in the disconnected detail', () => {
    const v = evaluateWhatsappHealth(input({ status: { connected: false, lastError: 'Connection closed (405)', lastDisconnectCode: 405 } }))
    expect(v.detail).toContain('405')
  })

  it('flags disconnected and unreachable bridges immediately', () => {
    expect(evaluateWhatsappHealth(input({ status: { connected: false, lastError: 'Logged out' } })).problem).toBe('disconnected')
    expect(evaluateWhatsappHealth(input({ status: null, statusError: 'ECONNREFUSED' })).problem).toBe('unreachable')
  })
})

describe('probeWithRecheck', () => {
  const up = { status: { connected: true, lastError: null }, statusError: null }
  const down = { status: { connected: false, lastError: null, lastDisconnectCode: 503 }, statusError: null }
  const unreachable = { status: null, statusError: 'timeout' }
  const seq = (...r: Array<typeof up | typeof down | typeof unreachable>) => {
    let i = 0
    const calls = { n: 0 }
    return { calls, probe: async () => { calls.n++; return r[Math.min(i++, r.length - 1)]! } }
  }
  const noSleep = async () => {}

  it('does not re-probe a healthy bridge', async () => {
    const { probe, calls } = seq(up)
    expect(await probeWithRecheck(probe, 0, noSleep)).toBe(up)
    expect(calls.n).toBe(1)
  })

  it('a reconnect that heals between probes is healthy', async () => {
    const { probe } = seq(down, up)
    expect((await probeWithRecheck(probe, 0, noSleep)).status?.connected).toBe(true)
  })

  it('an unreachable bridge that answers the second time is healthy', async () => {
    const { probe } = seq(unreachable, up)
    expect((await probeWithRecheck(probe, 0, noSleep)).status?.connected).toBe(true)
  })

  it('a bridge still down on the second probe stays down', async () => {
    const { probe, calls } = seq(down, down)
    expect((await probeWithRecheck(probe, 0, noSleep)).status?.connected).toBe(false)
    expect(calls.n).toBe(2)
  })

  it('needsRepair is not re-probed', async () => {
    const repair = { status: { connected: false, lastError: null, needsRepair: true }, statusError: null }
    const { probe, calls } = seq(repair, up)
    await probeWithRecheck(probe, 0, noSleep)
    expect(calls.n).toBe(1)
  })
})

describe('decideHealthAction', () => {
  const bad = evaluateWhatsappHealth(input({ status: null }))
  const good = evaluateWhatsappHealth(input({}))

  it('alerts once, reminds after REMIND_HOURS, and announces recovery', () => {
    expect(decideHealthAction(bad, null, NOW)).toBe('alert')
    expect(decideHealthAction(bad, new Date(NOW.getTime() - H).toISOString(), NOW)).toBe('none')
    expect(decideHealthAction(bad, new Date(NOW.getTime() - REMIND_HOURS * H).toISOString(), NOW)).toBe('remind')
    expect(decideHealthAction(good, new Date(NOW.getTime() - H).toISOString(), NOW)).toBe('recovered')
    expect(decideHealthAction(good, null, NOW)).toBe('none')
  })
})
