/**
 * tRPC wrappers for "לדבר על" (meetingTopics router, packages/api/src/routers/meeting-topics.ts).
 * Same style as `lib/data.ts`: an untyped proxy client behind hand-written types.
 */
import { createTrpcClient } from './trpc'

export type MobileTopic = {
  id: string
  body: string
  note: string | null
  status: 'open' | 'discussed' | 'converted' | 'dropped'
  deferredCount: number
  anchor: { kind: 'person' | 'series'; id: string; label: string }
}

export type MobileMeetingTopics = {
  /** False once the meeting is over: its matching topics wait in `pending` for the next one. */
  upcoming: boolean
  /** True for a recurring meeting — a topic written here is for its next occurrence. */
  recurring: boolean
  seriesId: string | null
  open: MobileTopic[]
  pending: MobileTopic[]
  deferred: MobileTopic[]
  handled: MobileTopic[]
}

/** Exactly one of the three, like the server's `create` input. */
export type TopicAnchorInput = { personId: string } | { seriesId: string } | { meetingId: string }

export type TopicAction = 'discussed' | 'deferred' | 'dropped' | 'reopen'

export function fetchMeetingTopics(token: string, meetingId: string): Promise<MobileMeetingTopics> {
  return createTrpcClient(token).meetingTopics.listForMeeting.query({ meetingId })
}

export function fetchPersonTopics(token: string, personId: string): Promise<MobileTopic[]> {
  return createTrpcClient(token).meetingTopics.listForPerson.query({ personId })
}

export function createTopic(token: string, input: { body: string } & TopicAnchorInput): Promise<MobileTopic> {
  return createTrpcClient(token).meetingTopics.create.mutate(input)
}

export function setTopicStatus(
  token: string,
  input: { id: string; action: TopicAction; meetingId?: string },
): Promise<MobileTopic> {
  return createTrpcClient(token).meetingTopics.setStatus.mutate(input)
}

export function convertTopicToTask(
  token: string,
  input: { id: string; meetingId?: string },
): Promise<{ taskId: string }> {
  return createTrpcClient(token).meetingTopics.convertToTask.mutate(input)
}

export function deleteTopic(token: string, id: string): Promise<{ ok: true }> {
  return createTrpcClient(token).meetingTopics.delete.mutate({ id })
}

/** Recurring-meeting series, for the global quick add (`meetings.listSeries`). */
export type MobileSeriesOption = { id: string; title: string; cadence: string | null; nextDate: string | null }

export async function fetchSeriesOptions(token: string): Promise<MobileSeriesOption[]> {
  const rows = (await createTrpcClient(token).meetings.listSeries.query()) as {
    id: string
    title: string
    cadence?: string | null
    nextDate?: string | null
  }[]
  return rows.map((s) => ({ id: s.id, title: s.title, cadence: s.cadence ?? null, nextDate: s.nextDate ?? null }))
}
