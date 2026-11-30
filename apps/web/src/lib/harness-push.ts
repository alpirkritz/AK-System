import { getDb } from '@ak-system/database'
import {
  BEHAVIORAL_GENERIC_TEXT,
  BEHAVIORAL_PUSH_TYPE,
  blockedBehavioralPersonIds,
  formatInsightLines,
  harnessPushGate,
  harnessPushesToday,
  listOpenInsights,
  markInsightsShown,
  readHarnessPushSettings,
  recordPushOutcome,
  selectBehavioralToPush,
  selectInsightsToPush,
  urgentBehavioralPushedToday,
  type PushGate,
} from '@ak-system/api'
import { pushAssistantMessage } from '@/lib/push-notifications'
import { runEventAgentIfRouted } from '@/lib/notification-event-runner'

const NOTIFICATION_TYPE = 'harness_insight'

export interface HarnessPushResult {
  sent: number
  mode: 'agent' | 'template' | null
  /** Cards that were ready but held back, and why. They go out on the first run that is allowed to send. */
  held?: { count: number; reason: Exclude<PushGate, 'send'> }
  /** Set when nothing was delivered; the cards stay unstamped and are tried again. */
  failed?: string
}

/** Quiet hours and the daily ceiling are the owner's settings; both push paths obey them. */
async function pushGate(now: Date): Promise<PushGate> {
  const db = getDb()
  const [settings, pushedToday] = await Promise.all([readHarnessPushSettings(db), harnessPushesToday(db, now)])
  return harnessPushGate(now, settings, pushedToday)
}

/**
 * Push urgent insights (up to 5) and unpushed situation-level attention (up to 3), once per episode.
 * Runs through Hugo (the type's default agent) and falls back to the template on failure.
 * A card is stamped as notified only when something was delivered.
 * Shared by the 6-hourly full run and the hourly reason-only run.
 */
export async function pushHarnessInsights(now = new Date()): Promise<HarnessPushResult> {
  const db = getDb()
  const allOpen = await listOpenInsights(db, { limit: 50, now })
  const toSend = selectInsightsToPush(allOpen)
  if (toSend.length === 0) return { sent: 0, mode: null }

  const gate = await pushGate(now)
  if (gate !== 'send') return { sent: 0, mode: null, held: { count: toSend.length, reason: gate } }

  const ids = toSend.map((i) => i.id)
  const text = ['🔗 תובנות חוצות-תחומים', '', ...formatInsightLines(toSend)].join('\n')
  let mode: 'agent' | 'template' = 'agent'
  let delivered = false
  let failure: string | undefined
  try {
    const routed = await runEventAgentIfRouted(NOTIFICATION_TYPE, { context: text, url: '/' })
    if (routed.status === 'ran') delivered = true
    else mode = 'template'
  } catch (err) {
    console.error('[harness-push] agent run failed, falling back to template', err)
    mode = 'template'
  }
  if (mode === 'template') {
    try {
      const result = await pushAssistantMessage(text, 'cron', { typeId: NOTIFICATION_TYPE, url: '/' })
      // Not skipped means the message was saved and the in-app notification created, whatever the channels did.
      delivered = !result.skipped
      if (result.skipped) failure = 'notification type is disabled'
    } catch (err) {
      failure = err instanceof Error ? err.message : 'push failed'
      console.error('[harness-push] template push failed', err)
    }
  }
  const { gaveUp } = await recordPushOutcome(db, ids, delivered, now)
  if (!delivered) {
    return { sent: 0, mode, failed: `${failure ?? 'not delivered'}${gaveUp.length > 0 ? ` · gave up on ${gaveUp.length} after 3 attempts` : ''}` }
  }
  await markInsightsShown(db, ids, now).catch(() => undefined)
  return { sent: toSend.length, mode }
}

/**
 * Behavioral insights: urgent now (max 1/day), attention as one Sunday digest (max 3).
 * The text is deliberately generic; details live behind the app's own login.
 */
export async function pushBehavioralInsights(now = new Date()): Promise<{ sent: number; held?: PushGate }> {
  const db = getDb()
  const open = await listOpenInsights(db, { limit: 100, now })
  const blocked = await blockedBehavioralPersonIds(db, open.map((i) => i.personId).filter((id): id is string => !!id))
  const toSend = selectBehavioralToPush(open, {
    now,
    urgentPushedToday: await urgentBehavioralPushedToday(db, now),
    blockedPersonIds: blocked,
  })
  if (toSend.length === 0) return { sent: 0 }

  const gate = await pushGate(now)
  if (gate !== 'send') return { sent: 0, held: gate }

  const result = await pushAssistantMessage(BEHAVIORAL_GENERIC_TEXT, 'cron', { typeId: BEHAVIORAL_PUSH_TYPE, url: '/' })
  await recordPushOutcome(db, toSend.map((i) => i.id), !result.skipped, now)
  return { sent: result.skipped ? 0 : toSend.length }
}

/** Shared bearer check for cron routes. */
export function cronAuthorized(request: Request): boolean {
  const secret = process.env.CRON_SECRET
  if (!secret) return true
  const token = request.headers.get('authorization')?.replace(/^Bearer\s+/i, '')
  return token === secret
}
