import {
  createLiveMonitoringDeps,
  createLiveReleaseNotesDeps,
  isAgentEnabled,
  markAgentRan,
  monitoringTypeIdForEnv,
  RELEASE_NOTES_NOTIFICATION_TYPE_ID,
  runReleaseNotesListener,
} from '@ak-system/api'
import type { ReleaseEnv } from '@ak-system/api'
import { pushAssistantMessage } from '@/lib/push-notifications'

export const RELEASE_NOTES_AGENT_ID = '11_release_notes_listener'
export const MONITORING_AGENT_ID = '13_monitoring_listener'

export interface ReleaseNotesRunSummary {
  ok: boolean
  skipped?: 'disabled'
  baselined?: number
  announced?: Array<{ pageId: string; status: string }>
  error?: string
}

interface ListenerAgent {
  agentId: string
  /** Notification type for an announcement (monitoring: Dev and Prod are configured separately). */
  typeId: (a: { env?: ReleaseEnv | null }) => string
  /** Group named in the in-app note, e.g. "טכני". */
  groupLabel: string
  /** In-app notification title, given the announced record's title. */
  title: (a: { title: string }) => string
  deps: () => ReturnType<typeof createLiveReleaseNotesDeps>
}

/**
 * One listener pass, gated by the agent's on/off switch on /agents/manage
 * (`agent_schedules.enabled`). `force` is for the manual "run now" button,
 * which should work even while the switch is off.
 */
export async function runReleaseNotesAgent(opts?: { force?: boolean }): Promise<ReleaseNotesRunSummary> {
  return runListenerAgent(
    {
      agentId: RELEASE_NOTES_AGENT_ID,
      typeId: () => RELEASE_NOTES_NOTIFICATION_TYPE_ID,
      groupLabel: 'טכני',
      title: (a) => `Release notes — ${a.title}`,
      deps: createLiveReleaseNotesDeps,
    },
    opts,
  )
}

/** Same pass for the Notion monitoring-alerts DB → WhatsApp "monitoring". */
export async function runMonitoringAgent(opts?: { force?: boolean }): Promise<ReleaseNotesRunSummary> {
  return runListenerAgent(
    {
      agentId: MONITORING_AGENT_ID,
      typeId: (a) => monitoringTypeIdForEnv(a.env),
      groupLabel: 'monitoring',
      title: (a) => `Monitoring Alert — ${a.title}`,
      deps: createLiveMonitoringDeps,
    },
    opts,
  )
}

async function runListenerAgent(agent: ListenerAgent, opts?: { force?: boolean }): Promise<ReleaseNotesRunSummary> {
  const { agentId } = agent
  if (!opts?.force && !(await isAgentEnabled(agentId))) {
    return { ok: true, skipped: 'disabled' }
  }

  const result = await runReleaseNotesListener(agent.deps())
  if (!result.ok) {
    await markAgentRan(agentId, 'error', (result.error ?? 'failed').slice(0, 500))
    return { ok: false, error: result.error }
  }

  const failures: string[] = []
  for (const a of result.announcements) {
    // A still-retrying item is reported once it resolves (sent/failed/drafted).
    if (a.status === 'pending') {
      if (a.error) failures.push(`${a.title}: ${a.error}`)
      continue
    }
    const note =
      a.status === 'sent'
        ? `✅ נשלח לקבוצת ${agent.groupLabel}`
        : a.status === 'drafted'
          ? '📝 מצב טיוטה — לא נשלח ל-WhatsApp'
          : `⚠️ לא נשלח אחרי ניסיונות חוזרים (${a.error ?? 'שגיאה'})`
    if (a.status === 'failed') failures.push(`${a.title}: ${a.error ?? 'failed'}`)
    await pushAssistantMessage(`${a.message}\n\n---\n${note}`, 'cron', {
      title: `${a.env ? `${a.env.emoji} ${a.env.label} · ` : ''}${agent.title(a)}`,
      url: '/notifications',
      typeId: agent.typeId(a),
      // Group delivery already happened (or was skipped) above; never fall back to self-chat.
      whatsapp: false,
    })
  }

  await markAgentRan(
    agentId,
    failures.length ? 'error' : 'ok',
    failures.length ? failures.join('; ').slice(0, 500) : undefined,
  )
  return {
    ok: true,
    baselined: result.baselined,
    announced: result.announcements.map((a) => ({ pageId: a.pageId, status: a.status })),
  }
}
