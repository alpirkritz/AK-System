function getBridgeEnv() {
  const url = process.env.WHATSAPP_BRIDGE_URL
  const secret = process.env.WHATSAPP_BRIDGE_SECRET
  return { url, secret, configured: !!(url && secret) }
}

export function isBridgeConfigured(): boolean {
  return getBridgeEnv().configured
}

export async function bridgeFetch<T = unknown>(
  path: string,
  init?: RequestInit
): Promise<{ ok: boolean; status: number; data: T }> {
  const { url, secret, configured } = getBridgeEnv()
  if (!configured) {
    throw new Error('WhatsApp bridge not configured (WHATSAPP_BRIDGE_URL / WHATSAPP_BRIDGE_SECRET)')
  }
  const res = await fetch(`${url!.replace(/\/$/, '')}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${secret}`,
      'Content-Type': 'application/json',
      ...init?.headers,
    },
  })
  const data = (await res.json().catch(() => ({}))) as T
  return { ok: res.ok, status: res.status, data }
}

export interface DiscoveredGroup {
  jid: string
  name: string
  participantCount: number
  lastMessageAt: number | null
}

export interface BridgeStatus {
  connected: boolean
  selfJid: string
  qrAvailable: boolean
  lastError: string | null
  akWebhookConfigured?: boolean
  akWebhookHost?: string
  replyEnabled?: boolean
  /** Added by the self-healing bridge; absent on older builds. */
  recentDisconnects?: { at: number; statusCode: number | null; message: string; action: string }[]
  decryptFailures10m?: number
  needsRepair?: boolean
}

export interface GroupRulePayload {
  jid: string
  name: string
  enabled: boolean
  fomoEnabled: boolean
  fomoThreshold: number
  fomoWindowMinutes: number
  keywords: string[]
  summaryTimes: string[]
  labelSummaryTimes: string[]
  lastFomoAlertAt: string | null
}

export async function discoverGroups(): Promise<DiscoveredGroup[]> {
  const { ok, data } = await bridgeFetch<{ groups?: DiscoveredGroup[]; error?: string }>(
    '/groups/available'
  )
  if (!ok) {
    throw new Error((data as { error?: string }).error || 'Failed to discover groups')
  }
  return data.groups ?? []
}

export async function getBridgeStatus(): Promise<BridgeStatus> {
  const { ok, data } = await bridgeFetch<BridgeStatus>('/status')
  if (!ok) throw new Error('Failed to fetch bridge status')
  return data
}

/** JIDs currently watched by the bridge (in-memory watch list). Used for drift detection. */
export async function getBridgeWatchedGroups(): Promise<string[]> {
  const { ok, data } = await bridgeFetch<{ watchList?: string[] }>('/groups')
  if (!ok) throw new Error('Failed to fetch bridge groups')
  return data.watchList ?? []
}

export async function pushConfigToBridge(groups: GroupRulePayload[]): Promise<void> {
  const { ok, data } = await bridgeFetch<{ error?: string }>('/config/reload', {
    method: 'POST',
    body: JSON.stringify({ groups }),
  })
  if (!ok) {
    throw new Error((data as { error?: string }).error || 'Failed to reload bridge config')
  }
}

export async function summarizeGroup(groupJid: string): Promise<{ ok: boolean; error?: string }> {
  const { ok, data } = await bridgeFetch<{ ok?: boolean; error?: string }>('/groups/summarize', {
    method: 'POST',
    body: JSON.stringify({ groupJid }),
  })
  if (!ok) {
    return { ok: false, error: (data as { error?: string }).error || 'Summarize failed' }
  }
  return { ok: true }
}

export async function summarizeAllGroups(): Promise<{
  results: Record<string, { ok: boolean; error?: string }>
}> {
  const { ok, data } = await bridgeFetch<{ results?: Record<string, { ok: boolean; error?: string }> }>(
    '/groups/summarize-all',
    { method: 'POST' },
  )
  if (!ok) {
    throw new Error((data as { error?: string }).error || 'Summarize-all failed')
  }
  return { results: data.results ?? {} }
}

export async function summarizeCluster(input: {
  clusterName: string
  groupJids: string[]
}): Promise<{ ok: boolean; error?: string }> {
  const { ok, data } = await bridgeFetch<{ ok?: boolean; error?: string }>('/groups/summarize-cluster', {
    method: 'POST',
    body: JSON.stringify({
      clusterName: input.clusterName,
      groupJids: input.groupJids,
    }),
  })
  if (!ok) {
    return { ok: false, error: (data as { error?: string }).error || 'Cluster summarize failed' }
  }
  return { ok: true }
}

export function isEmptyBufferError(error?: string): boolean {
  if (!error) return false
  const lower = error.toLowerCase()
  return lower.includes('no buffered messages')
}

export async function sendBridgeText(text: string): Promise<{ ok: boolean; error?: string }> {
  const { ok, data } = await bridgeFetch<{ error?: string }>('/send', {
    method: 'POST',
    body: JSON.stringify({ text: text.slice(0, 65000) }),
  })
  if (!ok) {
    return { ok: false, error: (data as { error?: string }).error || 'Send failed' }
  }
  return { ok: true }
}

/**
 * Send into a specific WhatsApp group — only works for a JID the bridge has
 * allow-listed via WHATSAPP_ALLOWED_GROUP_JIDS (see apps/whatsapp-bridge's
 * `/send-group` route). Distinct from `sendBridgeText`, which is self-chat
 * only. See docs/specs/tier1-qa-whatsapp-agent.md §5.
 */
export async function sendBridgeGroupText(
  groupJid: string,
  text: string,
): Promise<{ ok: boolean; error?: string }> {
  const { ok, data } = await bridgeFetch<{ error?: string }>('/send-group', {
    method: 'POST',
    body: JSON.stringify({ to: groupJid, text: text.slice(0, 65000) }),
  })
  if (!ok) {
    return { ok: false, error: (data as { error?: string }).error || 'Group send failed' }
  }
  return { ok: true }
}
