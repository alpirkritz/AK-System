/**
 * tRPC wrappers for the secondary screens (relationships, commitments, waiting, memory,
 * updates sources). Same style as lib/data.ts: an untyped proxy client, hand-written types.
 * Every call here targets a procedure that already exists on the deployed server.
 */
import { createTrpcClient } from './trpc'
import type { MobileCommitment } from './data'
import type { AttentionStatus, BoardTrend } from './secondary-format'

// ── Relationship board ────────────────────────────────────────────────────────

export interface BoardAttention {
  status: AttentionStatus | null
  reasons: string[]
  severity: number
  lastContact: { date: string; channel: string } | null
  last1on1Date: string | null
  next1on1Date: string | null
  suppressed: 'scheduled' | 'acknowledged' | null
  email?: string | null
}

export interface BoardCard {
  id: string
  name: string
  /** People only: the cross-channel status. */
  attention?: BoardAttention | null
  trend: BoardTrend
  recentAvg: number | null
  olderAvg: number | null
  count: number
  minForTrend: number
  avgScore: number | null
  lastDate: string | null
  latestMood: string | null
  latestInsight: string | null
  dataReason: string
  note: string | null
  timeline: { meetingId: string; date: string; title: string; score: number | null; sentiment: number }[]
}

export interface BoardSummary {
  analysedMeetings: number
  peopleWithData: number
  circlesWithData: number
  pendingBacklog: number
}

export interface RelationshipBoard {
  people: BoardCard[]
  circles: BoardCard[]
  summary: BoardSummary | null
}

/** Older servers may omit the newer card fields; fill them so the screen never reads undefined. */
function normalizeCard(raw: Partial<BoardCard> & { id: string; name: string }): BoardCard {
  const attention = raw.attention
    ? { ...raw.attention, reasons: Array.isArray(raw.attention.reasons) ? raw.attention.reasons : [] }
    : null
  return {
    id: raw.id,
    name: raw.name,
    attention,
    trend: raw.trend ?? null,
    recentAvg: raw.recentAvg ?? null,
    olderAvg: raw.olderAvg ?? null,
    count: raw.count ?? 0,
    minForTrend: raw.minForTrend ?? 0,
    avgScore: raw.avgScore ?? null,
    lastDate: raw.lastDate ?? null,
    latestMood: raw.latestMood ?? null,
    latestInsight: raw.latestInsight ?? null,
    dataReason: raw.dataReason ?? '',
    note: raw.note ?? null,
    timeline: Array.isArray(raw.timeline) ? raw.timeline : [],
  }
}

export async function fetchFullRelationshipBoard(token: string): Promise<RelationshipBoard> {
  const client = createTrpcClient(token)
  const res = (await client.insights.relationshipBoard.query()) as {
    people?: BoardCard[]
    circles?: BoardCard[]
    summary?: Partial<BoardSummary> | null
  }
  const s = res.summary
  return {
    people: (res.people ?? []).map(normalizeCard),
    circles: (res.circles ?? []).map(normalizeCard),
    summary: s
      ? {
          analysedMeetings: s.analysedMeetings ?? 0,
          peopleWithData: s.peopleWithData ?? 0,
          circlesWithData: s.circlesWithData ?? 0,
          pendingBacklog: s.pendingBacklog ?? 0,
        }
      : null,
  }
}

/** "ראיתי" (ack=true) / "החזר לרשימה" (ack=false). */
export async function acknowledgeAttention(token: string, personId: string, ack: boolean): Promise<void> {
  const client = createTrpcClient(token)
  await client.insights.acknowledgeAttention.mutate({ personId, ack })
}

export async function runAnalysisBacklog(
  token: string,
  limit = 5,
): Promise<{ analysed: number; failed: number; remaining: number }> {
  const client = createTrpcClient(token)
  return (await client.insights.runAnalysisBacklog.mutate({ limit })) as {
    analysed: number
    failed: number
    remaining: number
  }
}

// ── Commitments ───────────────────────────────────────────────────────────────

export interface ProposedCommitment extends MobileCommitment {
  personColor?: string | null
  senderJid?: string | null
  sourceId?: string | null
  /** Web path (`/meetings/<id>`) or absolute URL; see `resolveSourceLink`. */
  sourceUrl?: string | null
}

export async function fetchProposedCommitmentsFull(
  token: string,
  owner: 'all' | 'me' | 'them' = 'all',
): Promise<ProposedCommitment[]> {
  const client = createTrpcClient(token)
  return ((await client.commitments.listProposed.query({ owner })) ?? []) as ProposedCommitment[]
}

export interface CommitmentContextMessage {
  id: string
  speaker: string
  text: string
  ts: number
  isSource: boolean
}

export async function fetchCommitmentContext(
  token: string,
  commitmentId: string,
): Promise<{ chatName: string | null; messages: CommitmentContextMessage[] }> {
  const client = createTrpcClient(token)
  const res = (await client.commitments.sourceContext.query({ commitmentId })) as {
    chatName: string | null
    messages?: CommitmentContextMessage[]
  }
  return { chatName: res?.chatName ?? null, messages: res?.messages ?? [] }
}

export interface CommitmentTaskPrefill {
  title: string
  dueDate: string | null
  projectId: string | null
  assigneeId: string | null
  meetingId: string | null
  explanations: Record<string, string>
}

export async function fetchCommitmentTaskPrefill(token: string, commitmentId: string): Promise<CommitmentTaskPrefill> {
  const client = createTrpcClient(token)
  const res = (await client.commitments.taskPrefill.query({ commitmentId })) as Partial<CommitmentTaskPrefill>
  return {
    title: res.title ?? '',
    dueDate: res.dueDate ?? null,
    projectId: res.projectId ?? null,
    assigneeId: res.assigneeId ?? null,
    meetingId: res.meetingId ?? null,
    explanations: res.explanations ?? {},
  }
}

/** One-tap accept: the server creates the task itself. */
export async function acceptCommitmentDirect(
  token: string,
  commitmentId: string,
): Promise<{ taskId: string; notionSynced: boolean }> {
  const client = createTrpcClient(token)
  const res = (await client.commitments.accept.mutate({ commitmentId })) as { taskId: string; notionSynced?: boolean }
  return { taskId: res.taskId, notionSynced: !!res.notionSynced }
}

/** Accept a proposed commitment with a task the app already created. */
export async function acceptCommitmentWithTask(token: string, commitmentId: string, taskId: string): Promise<void> {
  const client = createTrpcClient(token)
  await client.commitments.accept.mutate({ commitmentId, taskId })
}

/** Attach a task to an accepted `owner=them` commitment that has none ("חייבים לי"). */
export async function linkCommitmentTask(token: string, commitmentId: string, taskId: string): Promise<void> {
  const client = createTrpcClient(token)
  await client.commitments.linkTask.mutate({ commitmentId, taskId })
}

export async function saveUnknownContact(token: string, commitmentId: string): Promise<{ personId: string }> {
  const client = createTrpcClient(token)
  return (await client.commitments.saveUnknownContact.mutate({ commitmentId })) as { personId: string }
}

export async function linkUnknownContact(
  token: string,
  commitmentId: string,
  personId: string,
): Promise<{ personId: string }> {
  const client = createTrpcClient(token)
  return (await client.commitments.linkUnknownContact.mutate({ commitmentId, personId })) as { personId: string }
}

// ── Memory ────────────────────────────────────────────────────────────────────

export type MemoryKind = 'memory' | 'knowledge' | 'instruction'

export interface MemoryLink {
  kind: string
  entityId: string
  label?: string | null
}

export interface MemoryItem {
  id: string
  content: string
  kind: string
  source: string
  pinned: boolean
  updatedAt?: string | null
  links: MemoryLink[]
  /** Proposals only: JSON evidence list written by the distiller. */
  evidence?: string | null
  replacesMemoryId?: string | null
}

function normalizeMemory(raw: Partial<MemoryItem> & { id: string }): MemoryItem {
  return {
    id: raw.id,
    content: raw.content ?? '',
    kind: raw.kind ?? 'memory',
    source: raw.source ?? 'manual',
    pinned: !!raw.pinned,
    updatedAt: raw.updatedAt ?? null,
    links: Array.isArray(raw.links) ? raw.links : [],
    evidence: raw.evidence ?? null,
    replacesMemoryId: raw.replacesMemoryId ?? null,
  }
}

export async function fetchMemoryItems(
  token: string,
  filter?: { kind?: MemoryKind; scope?: 'global' | 'scoped'; limit?: number },
): Promise<MemoryItem[]> {
  const client = createTrpcClient(token)
  const rows = (await client.memory.memories.list.query(filter ?? {})) as Array<Partial<MemoryItem> & { id: string }>
  return (rows ?? []).map(normalizeMemory)
}

export async function fetchMemoryProposals(token: string): Promise<MemoryItem[]> {
  const client = createTrpcClient(token)
  const rows = (await client.memory.memories.list.query({ status: 'proposed', limit: 100 })) as Array<
    Partial<MemoryItem> & { id: string }
  >
  return (rows ?? []).map(normalizeMemory)
}

export async function fetchMemoryProposalCount(token: string): Promise<number> {
  const client = createTrpcClient(token)
  const res = (await client.memory.proposals.count.query()) as { pending?: number }
  return res?.pending ?? 0
}

export async function acceptMemoryProposal(token: string, id: string, content?: string): Promise<void> {
  const client = createTrpcClient(token)
  await client.memory.proposals.accept.mutate(content !== undefined ? { id, content } : { id })
}

export async function rejectMemoryProposals(token: string, ids: string[]): Promise<void> {
  if (ids.length === 0) return
  const client = createTrpcClient(token)
  await client.memory.proposals.reject.mutate({ ids })
}

export async function createMemoryItem(
  token: string,
  input: { content: string; kind: 'memory' | 'knowledge' },
): Promise<MemoryItem | null> {
  const client = createTrpcClient(token)
  const row = (await client.memory.memories.create.mutate({
    content: input.content,
    kind: input.kind,
    source: 'manual',
  })) as (Partial<MemoryItem> & { id: string }) | null
  return row ? normalizeMemory(row) : null
}

export async function updateMemoryContent(token: string, id: string, content: string): Promise<void> {
  const client = createTrpcClient(token)
  await client.memory.memories.update.mutate({ id, content })
}

// ── Owner profile ("מי אני ומה חשוב עכשיו") ───────────────────────────────────

export interface OwnerProfile {
  roles: string
  principles: string
  priorities: { id?: string; title: string; until?: string | null }[]
  updatedAt: string | null
}

export async function fetchOwnerProfile(token: string): Promise<OwnerProfile> {
  const client = createTrpcClient(token)
  const res = (await client.ownerProfile.get.query()) as Partial<OwnerProfile> | null
  return {
    roles: res?.roles ?? '',
    principles: res?.principles ?? '',
    priorities: Array.isArray(res?.priorities) ? res!.priorities! : [],
    updatedAt: res?.updatedAt ?? null,
  }
}

/** Saves roles and principles only; the server keeps the priorities list when it is omitted. */
export async function saveOwnerProfileText(
  token: string,
  input: { roles: string; principles: string },
): Promise<void> {
  const client = createTrpcClient(token)
  await client.ownerProfile.set.mutate({ roles: input.roles, principles: input.principles })
}

// ── Feed sources ──────────────────────────────────────────────────────────────

export type FeedSourceCategory = 'economics' | 'us_market' | 'ai_tech' | 'israel_market'

export interface FeedSource {
  id: string
  name: string
  url: string
  category: string
}

export async function fetchFeedSources(token: string): Promise<FeedSource[]> {
  const client = createTrpcClient(token)
  return ((await client.feed.listSources.query()) ?? []) as FeedSource[]
}

export async function createFeedSource(
  token: string,
  input: { name: string; url: string; category: FeedSourceCategory },
): Promise<void> {
  const client = createTrpcClient(token)
  await client.feed.createSource.mutate(input)
}

export async function deleteFeedSource(token: string, id: string): Promise<void> {
  const client = createTrpcClient(token)
  await client.feed.deleteSource.mutate({ id })
}
