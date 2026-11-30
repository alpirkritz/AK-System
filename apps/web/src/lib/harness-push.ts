import { getDb } from '@ak-system/database'
import {
  BEHAVIORAL_GENERIC_TEXT,
  BEHAVIORAL_PUSH_TYPE,
  blockedBehavioralPersonIds,
  formatInsightLines,
  digestDue,
  harnessPushGate,
  harnessPushesToday,
  listOpenInsights,
  markDigestSent,
  markInsightsShown,
  readDigestSentOn,
  readHarnessPushSettings,
  recordPushOutcome,
  resolveNotificationChannels,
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

/** Where a push about these cards should land: on the card itself, or on the open list. */
export function insightPushUrl(ids: string[]): string {
  return ids.length === 1 ? `/?insight=${encodeURIComponent(ids[0])}` : '/?insights=open'
}

/**
 * Urgent cards (up to 5) go out on the next run that is allowed to send. Cards that only need
 * attention (up to 3, situation kinds) go once a day as a digest. Selection is from every open
 * live card: the dashboard's one-card-per-person rule does not decide what is worth a push.
 * Runs through Hugo (the type's default agent) and falls back to the template on failure.
 * A card is stamped as notified only when something was delivered.
 */
export async function pushHarnessInsights(now = new Date()): Promise<HarnessPushResult> {
  const db = getDb()
  const allOpen = await listOpenInsights(db, { limit: 500, now, cuts: false })
  const candidates = selectInsightsToPush(allOpen)
  const settings = await readHarnessPushSettings(db)
  const includeDigest = digestDue(now, settings, await readDigestSentOn(db))
  const toSend = candidates.filter((i) => i.severity === 'urgent' || includeDigest)
  if (toSend.length === 0) return { sent: 0, mode: null }

  const gate = harnessPushGate(now, settings, await harnessPushesToday(db, now))
  if (gate !== 'send') return { sent: 0, mode: null, held: { count: toSend.length, reason: gate } }

  // The owner switched this notification off: no agent run, nothing stamped, nothing "sent".
  const channels = await resolveNotificationChannels(NOTIFICATION_TYPE)
  if (!channels.enabled) return { sent: 0, mode: null, failed: 'notification type is disabled' }

  const ids = toSend.map((i) => i.id)
  const url = insightPushUrl(ids)
  const text = ['🔗 תובנות חוצות-תחומים', '', ...formatInsightLines(toSend)].join('\n')
  // Hugo gets the cards as data, so it can cite what each one is based on and link to it.
  const context = [
    text,
    '',
    'Cards (JSON):',
    JSON.stringify(toSend.map((i) => ({ id: i.id, kind: i.kind, title: i.title, body: i.body, basedOn: i.sources.map((s) => `${s.kind}: ${s.label}`) }))),
    `Link: ${url}`,
  ].join('\n')
  let mode: 'agent' | 'template' = 'agent'
  let delivered = false
  let failure: string | undefined
  try {
    const routed = await runEventAgentIfRouted(NOTIFICATION_TYPE, { context, url })
    if (routed.status === 'ran') delivered = true
    else mode = 'template'
  } catch (err) {
    console.error('[harness-push] agent run failed, falling back to template', err)
    mode = 'template'
  }
  if (mode === 'template') {
    try {
      const result = await pushAssistantMessage(text, 'cron', { typeId: NOTIFICATION_TYPE, url })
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
  if (includeDigest && toSend.some((i) => i.severity !== 'urgent')) await markDigestSent(db, now)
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
