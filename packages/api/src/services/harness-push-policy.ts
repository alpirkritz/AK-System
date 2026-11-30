/**
 * When the harness may push, and what counts as having pushed (spec: harness-hardening, section J).
 *
 * The owner sets quiet hours and a daily ceiling. A card is marked as notified only when
 * something was actually delivered; a failed attempt is counted, and after three the card is
 * marked anyway so one broken channel cannot make the harness retry forever.
 */
import { eq, inArray, isNotNull } from 'drizzle-orm'
import { harnessInsights, userSettings, type getDb } from '@ak-system/database'
import { localDay, localMinuteOfDay } from '../lib/local-day'

type Db = ReturnType<typeof getDb>

const SETTINGS_ID = 'default'
export const DEFAULT_QUIET_START = '22:00'
export const DEFAULT_QUIET_END = '07:00'
export const DEFAULT_PUSH_DAILY_MAX = 3
export const MAX_PUSH_ATTEMPTS = 3

export interface HarnessPushSettings {
  quietStart: string
  quietEnd: string
  dailyMax: number
}

const HHMM = /^([01]?\d|2[0-3]):([0-5]\d)$/

export function isValidHhmm(value: string): boolean {
  return HHMM.test(value)
}

function minutes(hhmm: string, fallback: string): number {
  const match = HHMM.exec(hhmm) ?? HHMM.exec(fallback)
  return match ? Number(match[1]) * 60 + Number(match[2]) : 0
}

/** True when `now` falls inside the quiet window. The window may cross midnight; equal ends mean no quiet hours. */
export function inQuietHours(now: Date, settings: Pick<HarnessPushSettings, 'quietStart' | 'quietEnd'>): boolean {
  const start = minutes(settings.quietStart, DEFAULT_QUIET_START)
  const end = minutes(settings.quietEnd, DEFAULT_QUIET_END)
  if (start === end) return false
  const at = localMinuteOfDay(now)
  return start < end ? at >= start && at < end : at >= start || at < end
}

export async function readHarnessPushSettings(db: Db): Promise<HarnessPushSettings> {
  const [row] = await db
    .select({
      quietStart: userSettings.harnessQuietStart,
      quietEnd: userSettings.harnessQuietEnd,
      dailyMax: userSettings.harnessPushDailyMax,
    })
    .from(userSettings)
    .where(eq(userSettings.id, SETTINGS_ID))
    .limit(1)
  return {
    quietStart: row?.quietStart && isValidHhmm(row.quietStart) ? row.quietStart : DEFAULT_QUIET_START,
    quietEnd: row?.quietEnd && isValidHhmm(row.quietEnd) ? row.quietEnd : DEFAULT_QUIET_END,
    dailyMax: typeof row?.dailyMax === 'number' && row.dailyMax >= 0 ? row.dailyMax : DEFAULT_PUSH_DAILY_MAX,
  }
}

export async function writeHarnessPushSettings(db: Db, patch: Partial<HarnessPushSettings>): Promise<HarnessPushSettings> {
  const nowIso = new Date().toISOString()
  const values = {
    ...(patch.quietStart !== undefined ? { harnessQuietStart: patch.quietStart } : {}),
    ...(patch.quietEnd !== undefined ? { harnessQuietEnd: patch.quietEnd } : {}),
    ...(patch.dailyMax !== undefined ? { harnessPushDailyMax: patch.dailyMax } : {}),
  }
  if (Object.keys(values).length > 0) {
    const [row] = await db.select({ id: userSettings.id }).from(userSettings).where(eq(userSettings.id, SETTINGS_ID)).limit(1)
    if (row) await db.update(userSettings).set({ ...values, updatedAt: nowIso }).where(eq(userSettings.id, SETTINGS_ID))
    else await db.insert(userSettings).values({ id: SETTINGS_ID, ...values, updatedAt: nowIso })
  }
  return readHarnessPushSettings(db)
}

/** Harness pushes already sent on the owner's local day. One push may carry several cards; they share a stamp. */
export async function harnessPushesToday(db: Db, now = new Date()): Promise<number> {
  const today = localDay(now)
  // The stamp is an ISO instant; a local day spans at most the UTC day before and after it.
  const rows = await db
    .select({ notifiedAt: harnessInsights.notifiedAt, pushAttempts: harnessInsights.pushAttempts })
    .from(harnessInsights)
    .where(isNotNull(harnessInsights.notifiedAt))
  const stamps = new Set<string>()
  for (const row of rows) {
    if (row.notifiedAt && localDay(row.notifiedAt) === today) stamps.add(row.notifiedAt)
  }
  return stamps.size
}

/** The daily digest of "attention" cards goes out no earlier than this, local time. */
export const DIGEST_HOUR = 9

/**
 * Is today's digest due? Once a day, on the first run at or after 09:00 local — or after the end
 * of quiet hours when the owner's morning starts later than that.
 */
export function digestDue(now: Date, settings: Pick<HarnessPushSettings, 'quietStart' | 'quietEnd'>, sentOn: string | null): boolean {
  if (sentOn === localDay(now)) return false
  if (inQuietHours(now, settings)) return false
  const quietEnd = minutes(settings.quietEnd, DEFAULT_QUIET_END)
  // A quiet window that ends in the morning pushes the digest later; one that ends at night does not.
  const earliest = Math.max(DIGEST_HOUR * 60, quietEnd < 12 * 60 ? quietEnd : 0)
  return localMinuteOfDay(now) >= earliest
}

export async function readDigestSentOn(db: Db): Promise<string | null> {
  const [row] = await db.select({ on: userSettings.harnessDigestSentOn }).from(userSettings).where(eq(userSettings.id, SETTINGS_ID)).limit(1)
  return row?.on ?? null
}

export async function markDigestSent(db: Db, now = new Date()): Promise<void> {
  const [row] = await db.select({ id: userSettings.id }).from(userSettings).where(eq(userSettings.id, SETTINGS_ID)).limit(1)
  const on = localDay(now)
  if (row) await db.update(userSettings).set({ harnessDigestSentOn: on }).where(eq(userSettings.id, SETTINGS_ID))
  else await db.insert(userSettings).values({ id: SETTINGS_ID, harnessDigestSentOn: on, updatedAt: now.toISOString() })
}

export type PushGate = 'send' | 'quiet_hours' | 'daily_budget'

export function harnessPushGate(now: Date, settings: HarnessPushSettings, pushedToday: number): PushGate {
  if (inQuietHours(now, settings)) return 'quiet_hours'
  if (pushedToday >= settings.dailyMax) return 'daily_budget'
  return 'send'
}

/**
 * Record what happened to a push. Delivered: the cards are stamped. Not delivered: each card's
 * attempt count goes up, and a card that has now failed three times is stamped anyway.
 * Returns the ids that were given up on, for the run record.
 */
export async function recordPushOutcome(db: Db, ids: string[], delivered: boolean, now = new Date()): Promise<{ gaveUp: string[] }> {
  if (ids.length === 0) return { gaveUp: [] }
  const nowIso = now.toISOString()
  if (delivered) {
    await db.update(harnessInsights).set({ notifiedAt: nowIso }).where(inArray(harnessInsights.id, ids))
    return { gaveUp: [] }
  }
  const rows = await db
    .select({ id: harnessInsights.id, pushAttempts: harnessInsights.pushAttempts })
    .from(harnessInsights)
    .where(inArray(harnessInsights.id, ids))
  const gaveUp: string[] = []
  for (const row of rows) {
    const attempts = (row.pushAttempts ?? 0) + 1
    const giveUp = attempts >= MAX_PUSH_ATTEMPTS
    if (giveUp) gaveUp.push(row.id)
    await db
      .update(harnessInsights)
      .set({ pushAttempts: attempts, ...(giveUp ? { notifiedAt: nowIso } : {}) })
      .where(eq(harnessInsights.id, row.id))
  }
  return { gaveUp }
}
