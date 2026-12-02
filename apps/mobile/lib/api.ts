import Constants from 'expo-constants'

const raw = process.env.EXPO_PUBLIC_API_URL ?? Constants.expoConfig?.extra?.apiUrl ?? ''
export const API_URL = raw.replace(/\/$/, '')

export const CLIENT_HEADER = 'helm'

export type ChatMessage = {
  id: string
  role: 'user' | 'assistant'
  content: string
  channel?: string
  createdAt: string
}

export type AuthUser = {
  email: string
  name: string
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

async function apiFetch(
  path: string,
  options: RequestInit & { token?: string | null } = {},
): Promise<Response> {
  if (!API_URL) {
    throw new ApiError('EXPO_PUBLIC_API_URL is not configured', 0)
  }

  const { token, headers, ...rest } = options
  const mergedHeaders: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-AK-Client': CLIENT_HEADER,
    // Free ngrok domains serve an HTML "browser warning" interstitial instead
    // of proxying the request unless this header is present — breaks JSON
    // parsing on the client with no server-side signal. Harmless no-op for
    // Cloudflare tunnels / real deployments.
    'ngrok-skip-browser-warning': 'true',
    ...(headers as Record<string, string>),
  }
  if (token) mergedHeaders.Authorization = `Bearer ${token}`

  return fetch(`${API_URL}${path}`, { ...rest, headers: mergedHeaders })
    .then(async (res) => {
      // Free ngrok interstitial sometimes returns HTML 200 — rare after header above.
      return res
    })
    .catch((err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err)
      if (
        /UnknownHostException|Unable to resolve host|Network request failed|Failed to connect|ENOTFOUND/i.test(
          msg,
        )
      ) {
        throw new ApiError(
          `לא ניתן להתחבר לשרת (${API_URL}). בדוק Wi‑Fi/סלולר ושה-tunnel חי.`,
          0,
        )
      }
      throw err instanceof Error ? err : new ApiError(msg, 0)
    })
}

export async function signInWithGoogleIdToken(idToken: string): Promise<{
  accessToken: string
  user: AuthUser
}> {
  const res = await apiFetch('/api/auth/mobile/google', {
    method: 'POST',
    body: JSON.stringify({ idToken }),
  })
  const data = (await res.json()) as {
    accessToken?: string
    user?: AuthUser
    error?: string
  }
  if (!res.ok || !data.accessToken || !data.user) {
    throw new ApiError(data.error ?? 'Sign-in failed', res.status)
  }
  return { accessToken: data.accessToken, user: data.user }
}

/** Local-only sign-in — backend rejects outside NODE_ENV=development. */
export async function signInLocalDev(): Promise<{
  accessToken: string
  user: AuthUser
}> {
  const res = await apiFetch('/api/auth/mobile/dev', { method: 'POST', body: '{}' })
  const data = (await res.json()) as {
    accessToken?: string
    user?: AuthUser
    error?: string
  }
  if (!res.ok || !data.accessToken || !data.user) {
    throw new ApiError(data.error ?? 'Local sign-in failed', res.status)
  }
  return { accessToken: data.accessToken, user: data.user }
}

export async function fetchChatHistory(
  token: string,
  limit = 50,
): Promise<ChatMessage[]> {
  const res = await apiFetch(`/api/chat/history?limit=${limit}`, { token })
  const data = (await res.json()) as { messages?: ChatMessage[]; error?: string }
  if (!res.ok) throw new ApiError(data.error ?? 'Failed to load history', res.status)
  return data.messages ?? []
}

export async function sendChatMessage(
  token: string,
  message: string,
): Promise<{ userMessage: string; assistantMessage: string }> {
  const res = await apiFetch('/api/chat', {
    method: 'POST',
    token,
    body: JSON.stringify({ message }),
  })
  const data = (await res.json()) as {
    userMessage?: string
    assistantMessage?: string
    error?: string
  }
  if (!res.ok || !data.assistantMessage) {
    throw new ApiError(data.error ?? 'Chat failed', res.status)
  }
  return { userMessage: data.userMessage ?? message, assistantMessage: data.assistantMessage }
}

export async function registerFcmPushToken(token: string, fcmToken: string): Promise<void> {
  const res = await apiFetch('/api/push/fcm/register', {
    method: 'POST',
    token,
    body: JSON.stringify({ token: fcmToken, platform: 'android' }),
  })
  if (!res.ok) {
    const data = (await res.json()) as { error?: string }
    throw new ApiError(data.error ?? 'Push registration failed', res.status)
  }
}

export async function unregisterFcmPushToken(token: string, fcmToken: string): Promise<void> {
  await apiFetch('/api/push/fcm/register', {
    method: 'DELETE',
    token,
    body: JSON.stringify({ token: fcmToken }),
  })
}

export type AppNotification = {
  id: string
  title: string
  body: string
  url: string
  type: string
  readAt: string | null
  archivedAt?: string | null
  createdAt: string
}

/** Real deep-link target — not empty and not the notifications inbox itself. */
export function isNavigableNotificationUrl(url: string): boolean {
  const raw = url.trim()
  if (!raw) return false
  const path = raw.split('?')[0]?.replace(/\/+$/, '') || ''
  if (!path || path === '/notifications') return false
  return path.startsWith('/')
}

/**
 * Flatten a stored body into a dense one-line summary for the list row, which
 * clamps to two lines. Markdown markers are stripped because they read as noise
 * once flattened. The detail sheet renders the raw body with line breaks.
 */
export function notificationPreview(body: string, maxChars = 300): string {
  const flat = body
    .split('\n')
    .map((line) =>
      line
        .trim()
        .replace(/^#{1,6}\s+/, '')
        .replace(/^[-*+]\s+/, '')
        .replace(/^\d+[.)]\s+/, '')
        .replace(/^>\s*/, '')
        .replace(/\*\*|__|`/g, '')
        .trim(),
    )
    .filter(Boolean)
    .join(' · ')
    .replace(/\s+/g, ' ')
    .trim()
  if (flat.length <= maxChars) return flat
  return flat.slice(0, maxChars - 1) + '…'
}

/**
 * Screens a notification can open. Must stay in sync with `apps/mobile/app`.
 *
 * This union plus `mobileRouteForNotificationUrl` below is the single extension
 * point for deep links: every `mobile-web-parity` wave that ships a new screen
 * (finance, calendar, projects, memory, updates) has to add its path here and a
 * matching branch in the mapper, otherwise its pushes keep falling back to `/`.
 */
export type MobileNotificationRoute =
  | '/'
  | '/chat'
  | '/people'
  | '/tasks'
  | '/meetings'
  | '/reading-list'
  | '/account'
  | '/more'
  | '/agents'
  | '/projects'
  | '/calendar'
  | '/finance'
  | '/memory'
  | '/updates'
  | '/settings/notifications'
  | '/settings/dashboard'
  | '/settings/developer'
  | '/meeting/[id]'
  | '/task/[id]'
  | '/commitments'
  | '/waiting'
  | '/relationships'
  | '/record'
  | '/notifications'

export type MobileNotificationTarget = {
  pathname: MobileNotificationRoute
  /** Chat message to scroll to, from a `/chat?message=<id>` link. */
  message?: string
  /** Specialist agent id from `/chat?agent=<id>`. */
  agent?: string
  /** Meeting id from `/meetings?focus=<id>`. */
  focus?: string
  /** Record id for detail routes (`/meeting/[id]`, `/task/[id]`). */
  id?: string
}

/**
 * Router-ready href for a mapped target: pathname plus every param it carries.
 * The "עבור ליעד" button used to forward only `message`, so agent/meeting
 * links landed on generic lists.
 */
export function notificationHref(target: MobileNotificationTarget): {
  pathname: MobileNotificationRoute
  params: Record<string, string>
} {
  const params: Record<string, string> = {}
  if (target.message) params.message = target.message
  if (target.agent) params.agent = target.agent
  if (target.focus) params.focus = target.focus
  if (target.id) params.id = target.id
  return { pathname: target.pathname, params }
}

/**
 * Map a web notification URL onto the mobile screen that shows the same thing.
 * Every new Stack/tab route must get a branch here.
 */
export function mobileRouteForNotificationUrl(url: string): MobileNotificationTarget {
  const [rawPath = '', query = ''] = url.trim().split('?')
  const path = rawPath.replace(/\/+$/, '').toLowerCase()
  const params = query ? new URLSearchParams(query) : null
  const message = params?.get('message')?.trim() || undefined
  const agent = params?.get('agent')?.trim() || undefined
  const focus = params?.get('focus')?.trim() || undefined

  if (path === '/chat' || path.startsWith('/agents/chat')) {
    return { pathname: '/chat', message, agent }
  }
  // Web `/agents?agent=<id>` opens that agent's conversation; on mobile that's the chat tab.
  if (path.startsWith('/agents')) {
    return agent ? { pathname: '/chat', agent } : { pathname: '/agents' }
  }
  if (path.startsWith('/commitments')) return { pathname: '/commitments' }
  if (path.startsWith('/waiting')) return { pathname: '/waiting' }
  if (path.startsWith('/relationships')) return { pathname: '/relationships' }
  if (path.startsWith('/voice')) return { pathname: '/record' }
  if (path.startsWith('/people')) return { pathname: '/people' }
  // Ids keep their original case — only the path prefix is matched lower-cased.
  const idAfter = (prefix: string) => {
    const m = new RegExp(`^${prefix}/([^/]+)`, 'i').exec(rawPath.trim())
    return m?.[1] ? decodeURIComponent(m[1]) : undefined
  }
  const taskId = idAfter('/tasks')
  if (taskId) return { pathname: '/task/[id]', id: taskId }
  if (path.startsWith('/tasks')) return { pathname: '/tasks' }
  const meetingId = idAfter('/meetings?')
  if (meetingId) return { pathname: '/meeting/[id]', id: meetingId }
  if (path.startsWith('/meetings')) return { pathname: '/meetings', focus }
  if (path.startsWith('/reading-list')) return { pathname: '/reading-list' }
  if (path.startsWith('/projects')) return { pathname: '/projects' }
  if (path.startsWith('/calendar')) return { pathname: '/calendar' }
  if (path.startsWith('/finance')) return { pathname: '/finance' }
  if (path.startsWith('/memory')) return { pathname: '/memory' }
  if (path.startsWith('/updates')) return { pathname: '/updates' }
  if (path.startsWith('/settings/notifications')) return { pathname: '/settings/notifications' }
  if (path.startsWith('/settings/dashboard')) return { pathname: '/settings/dashboard' }
  if (path.startsWith('/settings/developer')) return { pathname: '/settings/developer' }
  if (path.startsWith('/settings')) return { pathname: '/more' }
  if (path.startsWith('/account')) return { pathname: '/account' }
  if (path === '' || path === '/') return { pathname: '/' }
  // Unknown destination: stay on the notifications screen instead of the dashboard.
  return { pathname: '/notifications' }
}

/** A notification URL that opens a real, specific mobile screen (not the inbox or dashboard). */
export function isMobileRoutableNotificationUrl(url: string): boolean {
  if (!isNavigableNotificationUrl(url)) return false
  const { pathname } = mobileRouteForNotificationUrl(url)
  return pathname !== '/notifications' && pathname !== '/'
}

export type AgentSummary = {
  id: string
  name: string
  role: string
  defaultName?: string
}

export async function fetchAgents(
  token: string,
): Promise<{ agents: AgentSummary[]; engine: string }> {
  const res = await apiFetch('/api/agents', { token })
  const data = (await res.json()) as {
    agents?: AgentSummary[]
    engine?: string
    error?: string
  }
  if (!res.ok) throw new ApiError(data.error ?? 'Failed to list agents', res.status)
  return { agents: data.agents ?? [], engine: data.engine ?? 'gemini' }
}

export async function fetchAgentHistory(token: string, agentId: string): Promise<ChatMessage[]> {
  const res = await apiFetch(`/api/agents/history?agentId=${encodeURIComponent(agentId)}`, {
    token,
  })
  const data = (await res.json()) as { messages?: ChatMessage[]; error?: string }
  if (!res.ok) throw new ApiError(data.error ?? 'Failed to load agent history', res.status)
  return data.messages ?? []
}

export async function sendAgentMessage(
  token: string,
  agentId: string,
  message: string,
): Promise<{ assistantMessage: string; engine: string }> {
  const res = await apiFetch('/api/agents/chat', {
    method: 'POST',
    token,
    body: JSON.stringify({ agentId, message }),
  })
  const data = (await res.json()) as {
    assistantMessage?: string
    engine?: string
    error?: string
  }
  if (!res.ok || !data.assistantMessage) {
    throw new ApiError(data.error ?? 'Agent chat failed', res.status)
  }
  return { assistantMessage: data.assistantMessage, engine: data.engine ?? 'gemini' }
}

export async function fetchNotifications(
  token: string,
  limit = 50,
): Promise<{ notifications: AppNotification[]; unreadCount: number }> {
  const res = await apiFetch(`/api/notifications?limit=${limit}`, { token })
  const data = (await res.json()) as {
    notifications?: AppNotification[]
    unreadCount?: number
    error?: string
  }
  if (!res.ok) throw new ApiError(data.error ?? 'Failed to load notifications', res.status)
  return {
    notifications: data.notifications ?? [],
    unreadCount: data.unreadCount ?? 0,
  }
}

export async function fetchNotificationById(
  token: string,
  id: string,
): Promise<AppNotification | null> {
  const res = await apiFetch(`/api/notifications?id=${encodeURIComponent(id)}`, { token })
  const data = (await res.json()) as {
    notification?: AppNotification
    error?: string
  }
  if (res.status === 404) return null
  if (!res.ok) throw new ApiError(data.error ?? 'Failed to load notification', res.status)
  return data.notification ?? null
}

export async function markNotificationRead(
  token: string,
  options: { id?: string; all?: boolean },
): Promise<void> {
  const res = await apiFetch('/api/notifications', {
    method: 'PATCH',
    token,
    body: JSON.stringify({ ...options, action: 'read' }),
  })
  if (!res.ok) {
    const data = (await res.json()) as { error?: string }
    throw new ApiError(data.error ?? 'Mark read failed', res.status)
  }
}

export async function archiveNotification(
  token: string,
  id: string,
  undo = false,
): Promise<void> {
  const res = await apiFetch('/api/notifications', {
    method: 'PATCH',
    token,
    body: JSON.stringify({ id, action: undo ? 'unarchive' : 'archive' }),
  })
  if (!res.ok) {
    const data = (await res.json()) as { error?: string }
    throw new ApiError(data.error ?? 'Archive failed', res.status)
  }
}

export async function archiveAllNotifications(
  token: string,
  options?: { undo?: boolean; batchAt?: string },
): Promise<{ updated: number; batchAt?: string }> {
  const res = await apiFetch('/api/notifications', {
    method: 'PATCH',
    token,
    body: JSON.stringify({
      action: options?.undo ? 'archiveAllUndo' : 'archiveAll',
      batchAt: options?.batchAt,
    }),
  })
  const data = (await res.json()) as { error?: string; updated?: number; batchAt?: string }
  if (!res.ok) {
    throw new ApiError(data.error ?? 'Archive all failed', res.status)
  }
  return { updated: data.updated ?? 0, batchAt: data.batchAt }
}

export async function sendTestPush(
  token: string,
): Promise<{ webSent: number; fcmSent: number }> {
  const res = await apiFetch('/api/push/test', {
    method: 'POST',
    token,
    body: JSON.stringify({
      title: 'ARO',
      body: 'נוטיפיקציית בדיקה ✓',
      url: '/chat',
    }),
  })
  const data = (await res.json()) as {
    webSent?: number
    fcmSent?: number
    error?: string
  }
  if (!res.ok) throw new ApiError(data.error ?? 'Test push failed', res.status)
  return { webSent: data.webSent ?? 0, fcmSent: data.fcmSent ?? 0 }
}
