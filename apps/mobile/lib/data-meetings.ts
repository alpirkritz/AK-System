/**
 * tRPC wrappers for the meetings + calendar screens (meeting detail/form, meetings list,
 * action-item tasks, calendar event sheet). Kept apart from `lib/data.ts`; same style:
 * the client is untyped, so every wrapper states its input and casts the result.
 * Inputs follow the zod schemas in packages/api/src/routers/{meetings,tasks,calendar}.ts.
 */
import { createTrpcClient } from './trpc'
import type { MobileMeeting, MobileTask, NotionSyncResult } from './data'
import type { MeetingWriteInput } from './meeting-form'

/** A Notion AI summary linked to the meeting (`meetings.getById` → `meetingNotes`). */
export type MobileMeetingNote = {
  id: string
  title: string
  date: string | null
  snippet: string | null
  bodyText?: string | null
  notionUrl: string | null
  sourceKind?: string | null
}

/** Full meeting row as `meetings.list` / `meetings.getById` return it. */
export type MobileMeetingFull = MobileMeeting & {
  endTime?: string | null
  location?: string | null
  projectId?: string | null
  typeId?: string | null
  workspaceId?: string | null
  calendarEventId?: string | null
  calendarSource?: string | null
  /** 'calendar' | 'manual' | 'notion_note' | … */
  source?: string | null
  notionPageId?: string | null
  meetingNotes?: MobileMeetingNote[]
}

export type MobileSeriesInstance = { id: string; title: string; date: string; time?: string | null }

export type MobileSeriesDetail = {
  id: string
  title: string
  cadence?: string | null
  rollingNotes?: string | null
  instances: MobileSeriesInstance[]
}

export type MobileMeetingPrep = {
  bodyText: string
  agentId: string | null
  /** 'agent' (the herald) or the built-in template. */
  source: string
  createdAt: string
  updatedAt: string
}

export type MobileMeetingInsight = {
  projectId: string | null
  atmosphereText: string
  scoreText: string
  people: Array<{
    personId: string
    name: string
    color: string | null
    trend: 'warming' | 'cooling' | 'stable' | null
    text: string
  }>
  insights: Array<{ meetingId: string; title: string; text: string }>
}

/** meetings.list — every meeting with `peopleIds` and `taskIds`. */
export async function fetchMeetingsFull(token: string): Promise<MobileMeetingFull[]> {
  const client = createTrpcClient(token)
  return (await client.meetings.list.query()) as MobileMeetingFull[]
}

/** meetings.getById — null when the meeting does not exist. */
export async function fetchMeetingFull(token: string, id: string): Promise<MobileMeetingFull | null> {
  const client = createTrpcClient(token)
  return (await client.meetings.getById.query({ id })) as MobileMeetingFull | null
}

/** meetings.create */
export async function createMeetingFull(
  token: string,
  input: MeetingWriteInput & { peopleIds?: string[] },
): Promise<MobileMeetingFull> {
  const client = createTrpcClient(token)
  return (await client.meetings.create.mutate(input)) as MobileMeetingFull
}

/**
 * meetings.update — the server rewrites the whole row, so build the input with
 * `buildMeetingUpdateInput` (lib/meeting-form.ts); never pass a partial object.
 */
export async function updateMeetingFull(
  token: string,
  input: MeetingWriteInput & { id: string },
): Promise<MobileMeetingFull & { notionSync?: NotionSyncResult }> {
  const client = createTrpcClient(token)
  return (await client.meetings.update.mutate(input)) as MobileMeetingFull & {
    notionSync?: NotionSyncResult
  }
}

/** tasks.listByMeeting */
export async function fetchMeetingTasks(token: string, meetingId: string): Promise<MobileTask[]> {
  const client = createTrpcClient(token)
  return (await client.tasks.listByMeeting.query({ meetingId })) as MobileTask[]
}

/** meetings.attachPerson — exactly one of `personId` / `name` (a new name creates the contact). */
export async function attachMeetingPerson(
  token: string,
  meetingId: string,
  who: { personId: string } | { name: string },
): Promise<{ personId: string; name: string; created: boolean }> {
  const client = createTrpcClient(token)
  return (await client.meetings.attachPerson.mutate({ meetingId, ...who })) as {
    personId: string
    name: string
    created: boolean
  }
}

/** meetings.detachPerson */
export async function detachMeetingPerson(token: string, meetingId: string, personId: string): Promise<void> {
  const client = createTrpcClient(token)
  await client.meetings.detachPerson.mutate({ meetingId, personId })
}

/** meetings.getPrep — the pre-meeting brief, or null when none was generated. */
export async function fetchMeetingPrep(token: string, meetingId: string): Promise<MobileMeetingPrep | null> {
  const client = createTrpcClient(token)
  return (await client.meetings.getPrep.query({ meetingId })) as MobileMeetingPrep | null
}

/** meetings.getInsight — null until the meeting has a completed analysis. */
export async function fetchMeetingInsight(token: string, meetingId: string): Promise<MobileMeetingInsight | null> {
  const client = createTrpcClient(token)
  return (await client.meetings.getInsight.query({ meetingId })) as MobileMeetingInsight | null
}

/** meetings.getAnalysis — only the status, to decide where the analysis sits on the page. */
export async function fetchMeetingAnalysisStatus(token: string, meetingId: string): Promise<string | null> {
  const client = createTrpcClient(token)
  const res = (await client.meetings.getAnalysis.query({ meetingId })) as { status?: string } | null
  return res?.status ?? null
}

/** meetings.getSeries — the series with its instances, newest first. */
export async function fetchSeriesDetail(token: string, seriesId: string): Promise<MobileSeriesDetail | null> {
  const client = createTrpcClient(token)
  const res = (await client.meetings.getSeries.query({ id: seriesId })) as
    | (Omit<MobileSeriesDetail, 'instances'> & { instances?: MobileSeriesInstance[] })
    | null
  if (!res) return null
  return {
    id: res.id,
    title: res.title,
    cadence: res.cadence ?? null,
    rollingNotes: res.rollingNotes ?? null,
    instances: res.instances ?? [],
  }
}

/** meetings.linkActionItemTasks — records which task each action item became. */
export async function linkActionItemTasks(
  token: string,
  analysisId: string,
  links: Array<{ actionItemIndex: number; taskId: string }>,
): Promise<{ linked: number }> {
  const client = createTrpcClient(token)
  return (await client.meetings.linkActionItemTasks.mutate({ analysisId, links })) as { linked: number }
}

// ─── Calendar ────────────────────────────────────────────────────────────────

/** Calendar event with the detail fields the event sheet shows. */
export type MobileCalEventDetail = {
  id: string
  title: string
  start: string
  end: string
  isAllDay?: boolean
  status?: string
  rsvp?: string
  location?: string | null
  description?: string | null
  htmlLink?: string | null
  calendarId?: string | null
  calendarName?: string | null
  calendarColor?: string | null
  accountEmail?: string | null
}

export type GoogleCalendarFetchError = { email: string; message: string }

/** calendar.events — events plus the per-account Google fetch errors. */
export async function fetchCalendarEventsWithErrors(
  token: string,
  startDate: string,
  endDate: string,
): Promise<{ events: MobileCalEventDetail[]; googleErrors: GoogleCalendarFetchError[] }> {
  const client = createTrpcClient(token)
  const res = (await client.calendar.events.query({ startDate, endDate })) as
    | { events?: MobileCalEventDetail[]; googleErrors?: GoogleCalendarFetchError[] }
    | MobileCalEventDetail[]
  if (Array.isArray(res)) return { events: res, googleErrors: [] }
  return { events: res.events ?? [], googleErrors: res.googleErrors ?? [] }
}

/** Calendar event id → CRM meeting id, for "פתח פגישה במערכת". */
export async function fetchCalendarMeetingLinks(token: string): Promise<Record<string, string>> {
  const meetings = await fetchMeetingsFull(token)
  const links: Record<string, string> = {}
  for (const m of meetings) {
    if (m.calendarEventId) links[m.calendarEventId] = m.id
  }
  return links
}
