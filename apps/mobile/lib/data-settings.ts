/**
 * Settings / agent-config wrappers added for mobile ↔ web parity. Shapes are hand-written from
 * packages/api/src/routers/{settings,agents,workspaces,meeting-types}.ts and the REST route
 * apps/web/src/app/api/agents/[id]/route.ts.
 */
import { API_URL, ApiError, CLIENT_HEADER } from './api'
import type { MobileAgentConfig, MobileMeetingType, MobileWorkspace } from './data'
import { createTrpcClient } from './trpc'

// ─── Agents ──────────────────────────────────────────────────────────────────

export const CALENDAR_OPTIMIZER_AGENT_ID = '06_calendar_optimizer'

/** `agents.list` rows carry two fields the older mobile type does not know about. */
export type AgentConfigFull = MobileAgentConfig & {
  /** Polling agents: the switch alone enables them, no clock times needed. */
  continuous?: boolean
  /** HH:MM → 0 (today) | 1 (tomorrow); only populated for the calendar optimizer. */
  scheduleDayOffsets?: Record<string, 0 | 1>
}

export async function saveAgentSchedule(
  token: string,
  input: {
    agentId: string
    enabled?: boolean
    scheduleTimes?: string[]
    scheduleDayOffsets?: Record<string, 0 | 1>
    triggerMessage?: string | null
  },
): Promise<AgentConfigFull> {
  const client = createTrpcClient(token)
  return (await client.agents.setSchedule.mutate(input)) as AgentConfigFull
}

export type AgentDocs = {
  /** The agent card markdown (A_Agents/<id>.md). */
  content: string
  workflowFile: string | null
  workflowContent: string | null
}

async function agentFetch(token: string, agentId: string, init?: RequestInit): Promise<Response> {
  if (!API_URL) throw new ApiError('EXPO_PUBLIC_API_URL is not configured', 0)
  return fetch(`${API_URL}/api/agents/${encodeURIComponent(agentId)}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      'X-AK-Client': CLIENT_HEADER,
      'ngrok-skip-browser-warning': 'true',
    },
  })
}

export async function fetchAgentDocs(token: string, agentId: string): Promise<AgentDocs> {
  const res = await agentFetch(token, agentId)
  const data = (await res.json().catch(() => ({}))) as Partial<AgentDocs> & { error?: string }
  if (!res.ok) throw new ApiError(data.error ?? 'טעינת כרטיס הסוכן נכשלה', res.status)
  return {
    content: typeof data.content === 'string' ? data.content : '',
    workflowFile: data.workflowFile ?? null,
    workflowContent: typeof data.workflowContent === 'string' ? data.workflowContent : null,
  }
}

export async function saveAgentDoc(
  token: string,
  agentId: string,
  target: 'instructions' | 'workflow',
  content: string,
): Promise<void> {
  const res = await agentFetch(token, agentId, { method: 'PUT', body: JSON.stringify({ content, target }) })
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string }
    throw new ApiError(data.error ?? 'השמירה נכשלה', res.status)
  }
}

// ─── Notifications ───────────────────────────────────────────────────────────

export type NotificationChannel = 'whatsapp' | 'push' | 'telegram'

export type NotificationPref = {
  id: string
  label: string
  description: string
  category: string
  enabled: boolean
  availableChannels: NotificationChannel[]
  channels: Record<NotificationChannel, boolean>
  schedulable?: boolean
  defaultTime?: string
  routable?: boolean
  suggestedAgentId?: string
  defaultAgentId?: string
  scheduleTimes?: string[]
  agentId?: string | null
  triggerMessage?: string | null
}

export type NotificationSettings = {
  items: NotificationPref[]
  channels: Partial<Record<NotificationChannel, boolean>> | null
  agents: { id: string; name: string }[]
}

export async function fetchNotificationSettings(token: string): Promise<NotificationSettings> {
  const client = createTrpcClient(token)
  const res = (await client.settings.notifications.list.query()) as Partial<NotificationSettings>
  return { items: res.items ?? [], channels: res.channels ?? null, agents: res.agents ?? [] }
}

export async function saveNotificationPref(
  token: string,
  input: {
    typeId: string
    enabled?: boolean
    channels?: Partial<Record<NotificationChannel, boolean>>
    scheduleTimes?: string[]
    agentId?: string | null
    triggerMessage?: string | null
  },
): Promise<void> {
  const client = createTrpcClient(token)
  await client.settings.notifications.upsert.mutate(input)
}

export async function resetNotificationDefaults(token: string): Promise<void> {
  const client = createTrpcClient(token)
  await client.settings.notifications.resetDefaults.mutate()
}

export type HarnessPushSettings = { quietStart: string; quietEnd: string; dailyMax: number }

export async function fetchHarnessPush(token: string): Promise<HarnessPushSettings> {
  const client = createTrpcClient(token)
  return (await client.settings.harnessPush.get.query()) as HarnessPushSettings
}

export async function saveHarnessPush(token: string, input: HarnessPushSettings): Promise<void> {
  const client = createTrpcClient(token)
  await client.settings.harnessPush.set.mutate(input)
}

// ─── Workspaces ("עולמות") ───────────────────────────────────────────────────

export type WorkspaceFull = MobileWorkspace & {
  kind?: string | null
  description?: string | null
  parentId?: string | null
}

export async function fetchWorkspacesFull(token: string): Promise<WorkspaceFull[]> {
  const client = createTrpcClient(token)
  return ((await client.workspaces.list.query()) ?? []) as WorkspaceFull[]
}

export async function fetchWorkspaceById(token: string, id: string): Promise<WorkspaceFull | null> {
  const client = createTrpcClient(token)
  return ((await client.workspaces.getById.query({ id })) ?? null) as WorkspaceFull | null
}

export async function saveWorkspace(
  token: string,
  input: {
    id: string
    name?: string
    color?: string
    kind?: 'employer' | 'own_company' | 'personal' | 'other' | null
    description?: string | null
    parentId?: string | null
  },
): Promise<void> {
  const client = createTrpcClient(token)
  await client.workspaces.update.mutate(input)
}

// ─── Meeting types ───────────────────────────────────────────────────────────

/** `meetingTypes.update` requires the name on every call (its input extends the create input). */
export async function saveMeetingType(
  token: string,
  input: { id: string; name: string; color?: string },
): Promise<MobileMeetingType | null> {
  const client = createTrpcClient(token)
  return ((await client.meetingTypes.update.mutate(input)) ?? null) as MobileMeetingType | null
}
