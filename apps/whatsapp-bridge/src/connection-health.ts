/**
 * Pure decision logic for keeping the WhatsApp socket alive. No I/O, no Baileys import —
 * the client feeds it events and acts on what it returns. See
 * docs/specs/whatsapp-bridge-self-healing.md.
 */

export const BACKOFF_BASE_MS = 3_000
export const BACKOFF_MAX_MS = 5 * 60_000
/** A connection that stayed open this long counts as healthy and resets the backoff. */
export const STABLE_OPEN_MS = 60_000

/** Baileys / WhatsApp status codes we treat specially. */
export const CLOSE_CODES = {
  badSession: 500,
  loggedOut: 401,
  timedOut: 408,
  connectionReplaced: 440,
  connectionClosed: 428,
  versionRejected: 405,
  restartRequired: 515,
} as const

export function backoffMs(attempt: number): number {
  const n = Math.max(0, Math.floor(attempt))
  return Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** n)
}

export type CloseDecision =
  | { action: 'reconnect'; delayMs: number; reason: string }
  | { action: 'stop'; reason: string; needsRepair: boolean }

/**
 * What to do when the socket closes. `attempt` is the number of consecutive failed
 * reconnects so far (0 for the first close after a stable connection).
 */
export function decideOnClose(statusCode: number | undefined, attempt: number): CloseDecision {
  switch (statusCode) {
    case CLOSE_CODES.loggedOut:
      return { action: 'stop', needsRepair: true, reason: 'Logged out — delete auth state and re-pair' }
    case CLOSE_CODES.connectionReplaced:
      // Another client took this session. Reconnecting just starts a fight that kicks both
      // sides off forever, so stop and say so.
      return {
        action: 'stop',
        needsRepair: false,
        reason: 'Connection replaced — another client is using this WhatsApp session',
      }
    case CLOSE_CODES.restartRequired:
      // Normal right after pairing: reconnect immediately, no penalty.
      return { action: 'reconnect', delayMs: 500, reason: 'Restart required' }
    case CLOSE_CODES.versionRejected:
      return { action: 'reconnect', delayMs: backoffMs(attempt), reason: 'WA Web version rejected (405) — refreshing version' }
    default:
      return { action: 'reconnect', delayMs: backoffMs(attempt), reason: `Connection closed (${statusCode ?? 'unknown'})` }
  }
}

export interface DisconnectRecord {
  at: number
  statusCode: number | null
  message: string
  action: 'reconnect' | 'stop'
}

/** Small ring buffer of recent disconnects, exposed through /status. */
export class DisconnectLog {
  private items: DisconnectRecord[] = []
  constructor(private readonly max = 20) {}

  add(rec: DisconnectRecord): void {
    this.items.push(rec)
    if (this.items.length > this.max) this.items.shift()
  }

  recent(): DisconnectRecord[] {
    return [...this.items]
  }
}

/** Sliding-window counter of events (decrypt failures, successful messages). */
export class WindowCounter {
  private stamps: number[] = []
  constructor(private readonly windowMs: number) {}

  note(now: number): void {
    this.stamps.push(now)
    this.prune(now)
  }

  count(now: number): number {
    this.prune(now)
    return this.stamps.length
  }

  private prune(now: number): void {
    const cutoff = now - this.windowMs
    let i = 0
    while (i < this.stamps.length && this.stamps[i] < cutoff) i++
    if (i > 0) this.stamps.splice(0, i)
  }
}

/** Does a Baileys log line describe a message we could not decrypt? */
export function isDecryptFailureLog(obj: unknown): boolean {
  if (!obj || typeof obj !== 'object') return false
  const err = (obj as { err?: { type?: unknown; message?: unknown } }).err
  if (!err) return false
  const type = typeof err.type === 'string' ? err.type : ''
  const message = typeof err.message === 'string' ? err.message : ''
  return (
    type === 'SessionError' ||
    type === 'MessageCounterError' ||
    /Bad MAC|No matching sessions|Key used already/i.test(message)
  )
}

export const DECRYPT_WINDOW_MS = 10 * 60_000
export const DECRYPT_FAILURE_THRESHOLD = 30
/** Ignore decrypt failures this long after a (re)connect. */
export const DECRYPT_GRACE_MS = 5 * 60_000
/** Baileys `badSession`: WhatsApp says our session data is invalid. */
export const BAD_SESSION_CODE = 500
export const BAD_SESSION_WINDOW_MS = 3 * 60 * 60_000
export const BAD_SESSION_LIMIT = 3
/** Minimum gap between automatic socket restarts for the same cause. */
export const RESTART_COOLDOWN_MS = 60 * 60_000
/** A second storm inside this period means a restart did not help — ask for a re-pair. */
export const REPAIR_ESCALATION_MS = 6 * 60 * 60_000

export type RecoveryAction = 'none' | 'restart' | 'needs-repair'

/**
 * Decrypt storm: many failures, zero messages read successfully in the same window, while the
 * socket claims to be connected. First time → restart the socket; a repeat soon after → the
 * session keys are bad and only a re-pair helps.
 */
export function decideOnDecryptStorm(input: {
  failures: number
  successes: number
  now: number
  lastRestartAt: number | null
  /** When the current connection opened. Right after (re)connecting, WhatsApp replays the offline
   *  backlog, much of which cannot be decrypted — that is not a storm. */
  openedAt?: number | null
}): RecoveryAction {
  const { failures, successes, now, lastRestartAt, openedAt } = input
  if (openedAt != null && now - openedAt < DECRYPT_GRACE_MS) return 'none'
  if (failures < DECRYPT_FAILURE_THRESHOLD || successes > 0) return 'none'
  if (lastRestartAt == null) return 'restart'
  if (now - lastRestartAt < RESTART_COOLDOWN_MS) return 'none'
  return now - lastRestartAt < REPAIR_ESCALATION_MS ? 'needs-repair' : 'restart'
}

/** Daytime silence that counts as a half-dead socket (Shabbat / holidays are legitimately quiet, so be patient). */
export const SILENCE_RESTART_MS = 90 * 60_000
/** Minimum gap between silence-triggered restarts. */
export const SILENCE_COOLDOWN_MS = 3 * 60 * 60_000
export const QUIET_HOURS = { fromHour: 23, toHour: 7 } as const

/** Local hour 0-23 in the given IANA time zone. */
export function localHour(now: number, timeZone: string): number {
  const h = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hourCycle: 'h23', timeZone }).format(now)
  return Number(h)
}

/** Epoch ms of today's quiet-period end (07:00) in the given zone. */
export function quietEndMs(now: number, timeZone: string): number {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(now)
      .map((p) => [p.type, p.value]),
  )
  const sinceMidnight = ((Number(parts.hour) * 60 + Number(parts.minute)) * 60 + Number(parts.second)) * 1000
  return now - sinceMidnight + QUIET_HOURS.toHour * 3_600_000
}

export function isQuietHour(hour: number): boolean {
  return hour >= QUIET_HOURS.fromHour || hour < QUIET_HOURS.toHour
}

/**
 * Liveness: connected but not a single inbound event for a long daytime stretch means the
 * socket is half-dead (the "looks connected, delivers nothing" failure).
 */
export function shouldRestartForSilence(input: {
  connected: boolean
  now: number
  lastEventAt: number | null
  openedAt: number | null
  lastRestartAt: number | null
  timeZone: string
}): boolean {
  const { connected, now, lastEventAt, openedAt, lastRestartAt, timeZone } = input
  if (!connected) return false
  if (isQuietHour(localHour(now, timeZone))) return false
  if (lastRestartAt != null && now - lastRestartAt < SILENCE_COOLDOWN_MS) return false
  // The night's silence never counts: the clock starts at the latest of the last event, the
  // connection opening and this morning's 07:00.
  const reference = Math.max(lastEventAt ?? 0, openedAt ?? 0, quietEndMs(now, timeZone))
  if (reference === 0) return false
  return now - reference >= SILENCE_RESTART_MS
}

/**
 * Repeated `badSession` (500) closes mean the saved keys are corrupt: reconnecting never fixes it,
 * only a fresh pairing does. Prod showed one every 50 minutes alongside total decrypt failure.
 */
export function isBadSessionLoop(recent: DisconnectRecord[], now: number): boolean {
  const n = recent.filter((r) => r.statusCode === BAD_SESSION_CODE && now - r.at < BAD_SESSION_WINDOW_MS).length
  return n >= BAD_SESSION_LIMIT
}
