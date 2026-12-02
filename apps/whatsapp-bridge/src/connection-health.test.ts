import { describe, expect, it } from 'vitest'
import {
  BACKOFF_MAX_MS,
  DECRYPT_FAILURE_THRESHOLD,
  DisconnectLog,
  REPAIR_ESCALATION_MS,
  RESTART_COOLDOWN_MS,
  SILENCE_COOLDOWN_MS,
  SILENCE_RESTART_MS,
  WindowCounter,
  backoffMs,
  decideOnClose,
  decideOnDecryptStorm,
  isBadSessionLoop,
  isDecryptFailureLog,
  DECRYPT_GRACE_MS,
  BAD_SESSION_WINDOW_MS,
  isQuietHour,
  shouldRestartForSilence,
} from './connection-health.js'

describe('backoffMs', () => {
  it('doubles from 3s and caps at 5 minutes', () => {
    expect(backoffMs(0)).toBe(3_000)
    expect(backoffMs(1)).toBe(6_000)
    expect(backoffMs(3)).toBe(24_000)
    expect(backoffMs(20)).toBe(BACKOFF_MAX_MS)
  })
})

describe('decideOnClose', () => {
  it('stops and asks for re-pair on logged out (401)', () => {
    expect(decideOnClose(401, 0)).toMatchObject({ action: 'stop', needsRepair: true })
  })
  it('stops without re-pair on replaced (440)', () => {
    const d = decideOnClose(440, 0)
    expect(d).toMatchObject({ action: 'stop', needsRepair: false })
    expect(d.reason).toMatch(/another client/i)
  })
  it('reconnects quickly on restart-required (515)', () => {
    expect(decideOnClose(515, 5)).toMatchObject({ action: 'reconnect', delayMs: 500 })
  })
  it('backs off for 405 and unknown codes', () => {
    expect(decideOnClose(405, 2)).toMatchObject({ action: 'reconnect', delayMs: 12_000 })
    expect(decideOnClose(undefined, 0)).toMatchObject({ action: 'reconnect', delayMs: 3_000 })
    expect(decideOnClose(428, 1)).toMatchObject({ action: 'reconnect', delayMs: 6_000 })
  })
})

describe('DisconnectLog', () => {
  it('keeps only the most recent entries', () => {
    const log = new DisconnectLog(3)
    for (let i = 0; i < 5; i++) log.add({ at: i, statusCode: 428, message: 'm', action: 'reconnect' })
    expect(log.recent().map((r) => r.at)).toEqual([2, 3, 4])
  })
})

describe('WindowCounter', () => {
  it('drops events outside the window', () => {
    const c = new WindowCounter(1000)
    c.note(0)
    c.note(500)
    c.note(1200)
    expect(c.count(1200)).toBe(2)
    expect(c.count(2600)).toBe(0)
  })
})

describe('isDecryptFailureLog', () => {
  it('matches Baileys decrypt errors', () => {
    expect(isDecryptFailureLog({ err: { type: 'SessionError', message: 'No matching sessions found for message' } })).toBe(true)
    expect(isDecryptFailureLog({ err: { type: 'MessageCounterError', message: 'Key used already or never filled' } })).toBe(true)
    expect(isDecryptFailureLog({ err: { type: 'Error', message: 'Bad MAC' } })).toBe(true)
  })
  it('ignores unrelated logs', () => {
    expect(isDecryptFailureLog({ err: { type: 'Error', message: 'Timed Out' } })).toBe(false)
    expect(isDecryptFailureLog({ msg: 'hi' })).toBe(false)
    expect(isDecryptFailureLog('Bad MAC')).toBe(false)
  })
})

describe('decideOnDecryptStorm', () => {
  const base = { failures: DECRYPT_FAILURE_THRESHOLD, successes: 0, now: 10_000_000, lastRestartAt: null }
  it('does nothing below the threshold or when messages still decrypt', () => {
    expect(decideOnDecryptStorm({ ...base, failures: DECRYPT_FAILURE_THRESHOLD - 1 })).toBe('none')
    expect(decideOnDecryptStorm({ ...base, successes: 1 })).toBe('none')
  })
  it('restarts the first time', () => {
    expect(decideOnDecryptStorm(base)).toBe('restart')
  })
  it('waits during the cooldown', () => {
    expect(decideOnDecryptStorm({ ...base, lastRestartAt: base.now - RESTART_COOLDOWN_MS + 1 })).toBe('none')
  })
  it('asks for a re-pair when a restart did not help', () => {
    expect(decideOnDecryptStorm({ ...base, lastRestartAt: base.now - RESTART_COOLDOWN_MS - 1 })).toBe('needs-repair')
  })
  it('restarts again once the escalation period has passed', () => {
    expect(decideOnDecryptStorm({ ...base, lastRestartAt: base.now - REPAIR_ESCALATION_MS - 1 })).toBe('restart')
  })
})

describe('decideOnDecryptStorm grace period', () => {
  it('ignores the offline-backlog replay right after connecting', () => {
    const now = 10_000_000
    const input = { failures: 500, successes: 0, now, lastRestartAt: null }
    expect(decideOnDecryptStorm({ ...input, openedAt: now - 30_000 })).toBe('none')
    expect(decideOnDecryptStorm({ ...input, openedAt: now - DECRYPT_GRACE_MS - 1 })).toBe('restart')
  })
})

describe('isBadSessionLoop', () => {
  const now = 100_000_000
  const rec = (at: number, statusCode: number | null) => ({ at, statusCode, message: 'm', action: 'reconnect' as const })
  it('flags three 500s within the window', () => {
    expect(isBadSessionLoop([rec(now - 1000, 500), rec(now - 2000, 500), rec(now - 3000, 500)], now)).toBe(true)
  })
  it('ignores other codes and old entries', () => {
    expect(isBadSessionLoop([rec(now - 1000, 500), rec(now - 2000, 428), rec(now - 3000, 500)], now)).toBe(false)
    expect(isBadSessionLoop([rec(now - BAD_SESSION_WINDOW_MS - 1, 500), rec(now - 1000, 500), rec(now - 2000, 500)], now)).toBe(false)
  })
})

describe('shouldRestartForSilence', () => {
  // 2026-12-02 12:00 UTC = 14:00 Asia/Jerusalem (daytime); 20:00 UTC = 22:00 local; 01:00 UTC = 03:00 local
  const noon = Date.UTC(2026, 11, 2, 12, 0, 0)
  const tz = 'Asia/Jerusalem'
  const base = { connected: true, now: noon, lastEventAt: noon - SILENCE_RESTART_MS - 1, openedAt: null, lastRestartAt: null, timeZone: tz }
  it('restarts after a long daytime silence', () => {
    expect(shouldRestartForSilence(base)).toBe(true)
  })
  it('ignores a disconnected socket and recent activity', () => {
    expect(shouldRestartForSilence({ ...base, connected: false })).toBe(false)
    expect(shouldRestartForSilence({ ...base, lastEventAt: noon - 60_000 })).toBe(false)
  })
  it('counts time since the connection opened when nothing has arrived yet', () => {
    expect(shouldRestartForSilence({ ...base, lastEventAt: null, openedAt: noon - 60_000 })).toBe(false)
    expect(shouldRestartForSilence({ ...base, lastEventAt: null, openedAt: noon - SILENCE_RESTART_MS - 1 })).toBe(true)
  })
  it('never restarts at night', () => {
    const night = Date.UTC(2026, 11, 2, 1, 0, 0)
    expect(shouldRestartForSilence({ ...base, now: night, lastEventAt: night - 5 * 3_600_000 })).toBe(false)
    expect(isQuietHour(3)).toBe(true)
    expect(isQuietHour(14)).toBe(false)
  })
  it('respects the cooldown after a restart', () => {
    expect(shouldRestartForSilence({ ...base, lastRestartAt: noon - SILENCE_COOLDOWN_MS + 60_000 })).toBe(false)
    expect(shouldRestartForSilence({ ...base, lastRestartAt: noon - SILENCE_COOLDOWN_MS - 1 })).toBe(true)
  })
  it('does not count the night: the clock starts at 07:00', () => {
    // last message 22:50 local; 07:05 local the next morning = 05:05 UTC
    const lastEventAt = Date.UTC(2026, 11, 1, 20, 50, 0)
    const morning = Date.UTC(2026, 11, 2, 5, 5, 0)
    expect(shouldRestartForSilence({ ...base, now: morning, lastEventAt })).toBe(false)
    // still silent 90+ minutes after 07:00 -> now it is suspicious
    const later = Date.UTC(2026, 11, 2, 5, 0, 0) + SILENCE_RESTART_MS + 60_000
    expect(shouldRestartForSilence({ ...base, now: later, lastEventAt })).toBe(true)
  })
})
