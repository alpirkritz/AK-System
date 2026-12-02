/**
 * tRPC wrappers for the people and projects screens. Same style as `lib/data.ts`:
 * an untyped proxy client behind hand-written types. Every input below mirrors the
 * zod schema of the procedure it calls (packages/api/src/routers/{people,projects,waiting,workspaces}.ts).
 */
import { createTrpcClient } from './trpc'
import type {
  MobileProjectStanding,
  MobileProjectWarmth,
  MobileTask,
  MobileWaitingBuckets,
} from './data'
import type { PeopleQuery, PersonPayload, WorldNode } from './people-helpers'

// ─── People ──────────────────────────────────────────────────────────────────

/** A full `people` row, as `people.getById` / `people.listPaginated` return it. */
export type MobilePersonFull = {
  id: string
  name: string
  role?: string | null
  email?: string | null
  color?: string | null
  phone?: string | null
  company?: string | null
  companyId?: string | null
  jobTitle?: string | null
  linkedin?: string | null
  tags?: string | null
  expertIn?: string | null
  lastContact?: string | null
  goal?: string | null
  contactFrequencyDays?: number | null
  notes?: string | null
  status?: string | null
}

export async function fetchPersonFull(token: string, id: string): Promise<MobilePersonFull | null> {
  const client = createTrpcClient(token)
  return (await client.people.getById.query({ id })) as MobilePersonFull | null
}

export async function createPersonFull(token: string, input: PersonPayload): Promise<MobilePersonFull> {
  const client = createTrpcClient(token)
  return (await client.people.create.mutate(input)) as MobilePersonFull
}

export async function updatePersonFull(
  token: string,
  id: string,
  input: PersonPayload,
): Promise<MobilePersonFull | null> {
  const client = createTrpcClient(token)
  return (await client.people.update.mutate({ id, ...input })) as MobilePersonFull | null
}

export async function fetchPeoplePage(
  token: string,
  query: PeopleQuery,
): Promise<{ items: MobilePersonFull[]; total: number }> {
  const client = createTrpcClient(token)
  const res = (await client.people.listPaginated.query(query)) as {
    items?: MobilePersonFull[]
    total?: number
  }
  return { items: res.items ?? [], total: Number(res.total ?? 0) }
}

export type MobilePeopleFilterOptions = {
  tags: string[]
  companies: string[]
  goals: string[]
  roles: string[]
  expertIn: string[]
}

export async function fetchPeopleFilterOptions(token: string): Promise<MobilePeopleFilterOptions> {
  const client = createTrpcClient(token)
  const res = (await client.people.filterOptions.query()) as Partial<MobilePeopleFilterOptions> | null
  return {
    tags: res?.tags ?? [],
    companies: res?.companies ?? [],
    goals: res?.goals ?? [],
    roles: res?.roles ?? [],
    expertIn: res?.expertIn ?? [],
  }
}

/** Free-text people search across every status. `query` must be non-empty. */
export async function searchPeople(token: string, query: string): Promise<MobilePersonFull[]> {
  const client = createTrpcClient(token)
  return (await client.people.search.query({ query })) as MobilePersonFull[]
}

/** Moves every link of `fromId` onto `toId`, then deletes `fromId`. */
export async function mergePeople(token: string, fromId: string, toId: string): Promise<void> {
  const client = createTrpcClient(token)
  await client.people.merge.mutate({ fromId, toId })
}

export type MobileRelatedMeeting = {
  id: string
  title: string
  date: string
  time?: string | null
  recurring?: string | null
  recurrenceDay?: string | null
}

export type MobileMeetingNote = {
  id: string
  title: string | null
  date: string | null
  snippet: string | null
  bodyText?: string | null
  notionUrl: string | null
  meetingId: string | null
  sourceKind?: string | null
}

export type MobilePersonRelated = {
  meetings: MobileRelatedMeeting[]
  tasks: MobileTask[]
  projects: { id: string; name: string; color: string | null }[]
  meetingNotes: MobileMeetingNote[]
}

export async function fetchPersonRelatedFull(token: string, id: string): Promise<MobilePersonRelated> {
  const client = createTrpcClient(token)
  const res = (await client.people.getRelated.query({ id })) as Partial<MobilePersonRelated> | null
  return {
    meetings: res?.meetings ?? [],
    tasks: res?.tasks ?? [],
    projects: res?.projects ?? [],
    meetingNotes: res?.meetingNotes ?? [],
  }
}

// ─── Waiting: what I owe a person, and one-line capture ──────────────────────

/** Open tasks on me that this person is linked to. */
export async function fetchOwedByMe(token: string, personId: string): Promise<MobileWaitingBuckets> {
  const client = createTrpcClient(token)
  return (await client.waiting.owedByMe.query({ personId })) as MobileWaitingBuckets
}

export type QuickAddDirection = 'iOwe' | 'theyOwe'

/** A commitment can only be `theyOwe`; the server rejects the other direction. */
export async function quickAddWaiting(
  token: string,
  input: { personId: string; title: string; direction: QuickAddDirection; as: 'task' | 'commitment' },
): Promise<{ kind: 'task' | 'commitment'; id: string }> {
  const client = createTrpcClient(token)
  return (await client.waiting.quickAdd.mutate(input)) as { kind: 'task' | 'commitment'; id: string }
}

// ─── Projects ────────────────────────────────────────────────────────────────

export type MobileProjectFull = {
  id: string
  name: string
  color?: string | null
  workspaceId?: string | null
  workspaceSource?: string | null
  notionPageId?: string | null
  companyName?: string | null
  /** Only on `projects.list` rows. */
  worldName?: string | null
}

export async function fetchProjectsFull(token: string): Promise<MobileProjectFull[]> {
  const client = createTrpcClient(token)
  return (await client.projects.list.query()) as MobileProjectFull[]
}

export async function fetchProjectFull(token: string, id: string): Promise<MobileProjectFull | null> {
  const client = createTrpcClient(token)
  return (await client.projects.getById.query({ id })) as MobileProjectFull | null
}

export type MobileRosterPerson = {
  id: string
  name: string
  color: string | null
  email?: string | null
  role?: string | null
}

export type MobileProjectRelatedFull = {
  people: MobileRosterPerson[]
  meetings: MobileRelatedMeeting[]
  tasks: MobileTask[]
  meetingNotes: MobileMeetingNote[]
  warmth: MobileProjectWarmth | null
  standing: MobileProjectStanding | null
}

export async function fetchProjectRelatedFull(token: string, id: string): Promise<MobileProjectRelatedFull> {
  const client = createTrpcClient(token)
  const res = (await client.projects.getRelated.query({ id })) as Partial<MobileProjectRelatedFull> | null
  return {
    people: res?.people ?? [],
    meetings: res?.meetings ?? [],
    tasks: res?.tasks ?? [],
    meetingNotes: res?.meetingNotes ?? [],
    warmth: res?.warmth ?? null,
    standing: res?.standing ?? null,
  }
}

export async function createProjectFull(
  token: string,
  input: { name: string; color?: string; workspaceId?: string | null },
): Promise<MobileProjectFull> {
  const client = createTrpcClient(token)
  return (await client.projects.create.mutate(input)) as MobileProjectFull
}

/**
 * `workspaceId` is sent only when the caller passes it: the server re-resolves the
 * world of every linked meeting whenever the key is present.
 */
export async function updateProjectFull(
  token: string,
  input: { id: string; name: string; color?: string; workspaceId?: string | null },
): Promise<MobileProjectFull | null> {
  const client = createTrpcClient(token)
  return (await client.projects.update.mutate(input)) as MobileProjectFull | null
}

export async function addProjectPerson(token: string, projectId: string, personId: string): Promise<void> {
  const client = createTrpcClient(token)
  await client.projects.addPerson.mutate({ projectId, personId })
}

export async function removeProjectPerson(token: string, projectId: string, personId: string): Promise<void> {
  const client = createTrpcClient(token)
  await client.projects.removePerson.mutate({ projectId, personId })
}

/** Worlds with their workspaces nested under them. */
export async function fetchWorkspaceTree(token: string): Promise<WorldNode[]> {
  const client = createTrpcClient(token)
  return ((await client.workspaces.tree.query()) ?? []) as WorldNode[]
}

/** Every meeting, used only to count meetings per project on the projects grid. */
export async function fetchMeetingProjectRefs(token: string): Promise<{ id: string; projectId?: string | null }[]> {
  const client = createTrpcClient(token)
  return (await client.meetings.list.query()) as { id: string; projectId?: string | null }[]
}
