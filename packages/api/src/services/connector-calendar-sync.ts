import { randomUUID } from 'crypto'
import { and, eq, gte, lte } from 'drizzle-orm'
import { getDb, outlookCalendarSnapshot } from '@ak-system/database'
import { withOutlook } from './outlook-api'
import { listCalendar, type CalEvent } from './outlook-client'

/**
 * Snapshot the work calendar (−14d…+90d by default) into outlook_calendar_snapshot
 * so availability questions answer instantly without a live round-trip. Upsert by
 * eventId — no duplicates.
 */

function isoLocal(d: Date): string {
  return d.toISOString().slice(0, 19)
}

function mapEvent(e: CalEvent) {
  return {
    subject: e.Subject ?? null,
    startAt: e.Start?.DateTime ?? null,
    endAt: e.End?.DateTime ?? null,
    isAllDay: e.IsAllDay ? 1 : 0,
    location: e.Location?.DisplayName ?? null,
    organizer: e.Organizer?.EmailAddress?.Name ?? e.Organizer?.EmailAddress?.Address ?? null,
    responseStatus: e.ResponseStatus?.Response ?? null,
    webLink: e.WebLink ?? null,
    raw: JSON.stringify(e),
    updatedAt: new Date().toISOString(),
  }
}

export async function syncOutlookCalendar(
  opts: { backDays?: number; aheadDays?: number } = {},
): Promise<{ synced: number }> {
  const back = opts.backDays ?? 14
  const ahead = opts.aheadDays ?? 90
  const start = isoLocal(new Date(Date.now() - back * 86400000))
  const end = isoLocal(new Date(Date.now() + ahead * 86400000))
  const events = await withOutlook((t) => listCalendar(t, { start, end, top: 100 }))
  const db = getDb()
  let synced = 0
  for (const e of events) {
    if (!e.Id) continue
    const fields = mapEvent(e)
    const existing = await db
      .select({ id: outlookCalendarSnapshot.id })
      .from(outlookCalendarSnapshot)
      .where(eq(outlookCalendarSnapshot.eventId, e.Id))
      .limit(1)
    if (existing[0]) {
      await db.update(outlookCalendarSnapshot).set(fields).where(eq(outlookCalendarSnapshot.eventId, e.Id))
    } else {
      await db.insert(outlookCalendarSnapshot).values({ id: randomUUID(), eventId: e.Id, ...fields })
    }
    synced++
  }
  return { synced }
}

export interface SnapshotEvent {
  eventId: string
  subject: string | null
  startAt: string | null
  endAt: string | null
  isAllDay: boolean
  location: string | null
  organizer: string | null
  responseStatus: string | null
  webLink: string | null
}

/** Read cached events in a window (ISO strings), oldest first — instant, no network. */
export async function getCalendarSnapshot(range: { from?: string; to?: string } = {}): Promise<SnapshotEvent[]> {
  const conds = []
  if (range.from) conds.push(gte(outlookCalendarSnapshot.startAt, range.from))
  if (range.to) conds.push(lte(outlookCalendarSnapshot.startAt, range.to))
  const rows = await getDb()
    .select()
    .from(outlookCalendarSnapshot)
    .where(conds.length ? and(...conds) : undefined)
  return rows
    .sort((a, b) => String(a.startAt).localeCompare(String(b.startAt)))
    .map((r) => ({
      eventId: r.eventId,
      subject: r.subject,
      startAt: r.startAt,
      endAt: r.endAt,
      isAllDay: !!r.isAllDay,
      location: r.location,
      organizer: r.organizer,
      responseStatus: r.responseStatus,
      webLink: r.webLink,
    }))
}
